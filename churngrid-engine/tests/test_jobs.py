"""The jobs as the app asks for them (kind `prepare`), and the datasets they leave behind (FR-63)."""

import copy
import json
import subprocess
import sys
from dataclasses import replace
from datetime import date, timedelta
from typing import Any

import polars as pl
import pytest
from churngrid_contract.models import (
    Checked,
    DatasetEraseResult,
    DatasetResult,
    Described,
    FactsPreview,
    FilePass,
    Prepared,
    Shown,
)
from churngrid_service.errors import CannotDoError
from churngrid_service.sealed import DamagedFileError
from conftest import Storage
from golden import CASES, LATE, SMALL, STAFFED, asked

from churngrid_engine.dataset import contacted, fingerprint, load, save
from churngrid_engine.facts import AS_OF, OUTCOME, RECORD, History
from churngrid_engine.prepare import Asked, facts_today, gather, history, records_today
from churngrid_engine.prepare.jobs import run


def ask(message: Any, body: dict[str, Any]) -> Any:
    got = run(json.loads(json.dumps(body)), lambda _: None)
    # Exactly what the contract allows
    return message.model_validate_json(json.dumps(got))


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_copies_in_parts_give_the_same_as_one_table(storage: Storage, case: dict[str, Any]) -> None:

    given = Prepared.model_validate_json(json.dumps(storage.prepared(case)))
    stored, whole = history(gather(Asked.of(given)), 90), history(gather(asked(case)), 90)
    assert stored.rows.equals(whole.rows)
    progress: list[int] = []
    assert facts_today(given, progress.append).rows.height == len(case["now"])
    assert progress
    everybody = records_today(given)
    # Those whose outcome is known too, each once
    assert everybody[RECORD].is_unique().all()
    assert everybody.height == len({row[0] for row in case["tables"][0]["rows"]})
    assert everybody[OUTCOME].sum() > 0


def test_suggest_and_describe(storage: Storage) -> None:
    data = storage.prepared(STAFFED)
    made = ask(Described, {"do": "suggest", "data": {**data, "recipe": {"steps": []}}})
    assert len(made.steps) == len(STAFFED["recipe"]["steps"])
    (one,) = (s for s in made.steps if s.step.kind == "dedupe")
    assert (one.why, one.count) == ("1 row repeats an ID already seen. The most complete row is kept.", 1)
    steps = [s.step.model_dump() for s in made.steps]
    again = ask(Described, {"do": "describe", "data": {**data, "recipe": {"steps": steps}}})
    assert again == made


def test_every_step_can_be_shown(storage: Storage) -> None:
    data = storage.prepared(STAFFED)
    # Even while it is off, it shows what it would do
    for step in data["recipe"]["steps"]:
        step["on"] = False
    seen = {}
    for step in data["recipe"]["steps"]:
        shown = ask(Shown, {"do": "show", "data": data, "step": step["id"]})
        seen[step["kind"]] = shown
        if step["kind"] in (
            "tenure",
            "renewal",
            "ratio",
            "late",
            "count",
            "trend",
            "since",
            "mean",
            "lookup",
        ):
            assert len(shown.facts) == 1, step
            assert len(shown.rows) == 5
            assert all(len(row.values) == 1 and row.name for row in shown.rows)
    assert {c.was: c.becomes for c in seen["tidy_ids"].changes}["DEMO-04114"] == "DEMO04114"
    assert [r.rows for r in seen["dedupe"].repeats] == [2]
    assert [(c.name, c.blank) for c in seen["blanks"].columns] == [("employees", 5)]
    assert {c.type.value if hasattr(c.type, "value") else c.type for c in seen["dates"].columns} == {"date"}
    assert seen["spellings"].changes
    # By name: the ones without a record come first, so that a person can approve them
    assert (seen["join"].join.rows, seen["join"].join.matched) == (125, 66)
    assert seen["join"].join.examples[0].record_id is None
    with pytest.raises(CannotDoError, match="not in the recipe"):
        run({"do": "show", "data": data, "step": "gone"}, lambda _: None)


def test_a_preview_of_the_facts(storage: Storage) -> None:
    data = storage.prepared(STAFFED)
    seen = ask(FactsPreview, {"do": "preview", "data": data, "records": []})
    assert (seen.records, len(seen.facts), len(seen.rows)) == (len(STAFFED["now"]), len(STAFFED["facts"]), 8)
    by_label = {f.fact.label: f.known for f in seen.facts}
    assert (by_label["Monthly fee"], by_label["Employees"], by_label["Call log in last 90 days"]) == (
        27,
        26,
        13,
    )
    some = ask(FactsPreview, {"do": "preview", "data": data, "records": ["C-1007", "gone"]})
    assert [row.record_id for row in some.rows] == ["C-1007"]
    assert some.rows[0] in seen.rows


def test_checks(storage: Storage) -> None:
    lines = ask(Checked, {"do": "check", "data": storage.prepared(SMALL)}).checks
    assert [(line.code, line.level) for line in lines][:2] == [
        ("records", "stop"),
        ("outcomes", "stop"),
    ]
    assert (lines[0].found, lines[0].needed) == (39, 100)


# Datasets


def freeze(storage: Storage, data: dict[str, Any], name: str = "set") -> Any:
    into = storage.given(name)
    return ask(DatasetResult, {"do": "dataset", "data": data, "into": into, "contacts": []})


def test_a_dataset_is_rebuilt_from_the_same_parts(storage: Storage) -> None:
    data = storage.prepared(LATE)
    first = freeze(storage, data).dataset
    assert (first.rows, first.records, first.outcomes, first.prepare) == (450, 450, 110, 1)

    # The same rows in other parts and another order are the same copy
    shuffled = copy.deepcopy(LATE)
    shuffled["tables"][0]["rows"].reverse()
    second = freeze(storage, storage.prepared(shuffled), "other").dataset
    assert second == first

    changed = copy.deepcopy(LATE)
    changed["tables"][0]["rows"][0][5] += 1
    assert freeze(storage, storage.prepared(changed), "third").dataset.fingerprint != first.fingerprint


def test_a_contact_counts_for_the_rows_whose_outcome_was_still_open() -> None:
    days = [date(2026, 1, 1), date(2026, 2, 1), date(2026, 6, 1)]
    rows = pl.DataFrame({RECORD: ["A", "A", "B"], AS_OF: days, OUTCOME: [False] * 3})
    past = History((), rows, 90, date(2026, 12, 1), True)
    first = date(2026, 1, 1)

    def on(*days: int, record: str = "A") -> int:
        return contacted(past, [(record, first + timedelta(days=day)) for day in days])

    # From the reference date itself to the last day of the window
    assert [on(-1), on(0), on(30), on(31), on(89), on(90), on(120), on(121)] == [0, 1, 1, 2, 2, 1, 1, 0]
    # Two contacts about the same row are one row
    assert on(0, 5, 10) == 1
    assert [on(160, record="B"), on(160, record="C"), on()] == [1, 0, 0]


def test_a_dataset_says_how_many_rows_had_a_contact(storage: Storage) -> None:
    data = storage.prepared(LATE)
    rows = history(gather(asked(LATE)), LATE["horizon"]).rows
    contacts = [{"record_id": rows[RECORD][at], "at": str(rows[AS_OF][at])} for at in (0, 7)]
    made = ask(
        DatasetResult, {"do": "dataset", "data": data, "into": storage.given("set"), "contacts": contacts}
    )
    assert made.dataset.contacted == 2
    # What is learned from is the same
    assert made.dataset.fingerprint == freeze(storage, data).dataset.fingerprint


def test_a_dataset_without_one_record_is_the_one_that_never_had_it(storage: Storage) -> None:
    made = freeze(storage, storage.prepared(LATE)).dataset
    past = load(FilePass.model_validate(storage.given("set", made.size)), made.fingerprint)
    gone = past.rows.filter(pl.col("outcome"))["record_id"][0]
    left = replace(past, rows=past.rows.filter(pl.col("record_id") != gone))

    def erase(size: int) -> Any:
        body = {
            "do": "erase",
            "file": storage.given("set", size),
            "into": storage.given("set"),
            "ids": [gone],
        }
        return ask(DatasetEraseResult, body)

    before = storage.files["/set"]
    first = erase(made.size)
    assert storage.files["/set"] != before
    assert (first.erased, first.rows) == (made.rows - left.rows.height, left.rows.height)
    assert (first.records, first.outcomes) == (made.records - 1, made.outcomes - 1)
    assert first.fingerprint == fingerprint(left)
    assert load(FilePass.model_validate(storage.given("set", first.size)), first.fingerprint).rows.equals(
        left.rows
    )
    # Asked again, it finds nothing, writes nothing and says the same
    written = storage.files["/set"]
    again = erase(first.size)
    assert (again.erased, again.fingerprint, again.size) == (0, first.fingerprint, first.size)
    assert storage.files["/set"] == written


def test_one_of_an_earlier_engine_can_still_be_erased_from(storage: Storage, monkeypatch) -> None:
    made = freeze(storage, storage.prepared(LATE)).dataset
    monkeypatch.setattr("churngrid_engine.dataset.PREPARE_VERSION", 2)
    given = storage.given("set", made.size)
    with pytest.raises(CannotDoError):
        load(FilePass.model_validate(given), made.fingerprint)
    body = {"do": "erase", "file": given, "into": storage.given("set"), "ids": ["nobody"]}
    assert ask(DatasetEraseResult, body).fingerprint == made.fingerprint


def test_a_dataset_is_read_back_as_it_was(storage: Storage) -> None:
    made = freeze(storage, storage.prepared(LATE)).dataset
    given = FilePass.model_validate(storage.given("set", made.size))
    past, wanted = load(given, made.fingerprint), history(gather(asked(LATE)), LATE["horizon"])
    assert past.rows.equals(wanted.rows)
    assert past.rows.schema == wanted.rows.schema
    assert (past.facts, past.horizon, past.today, past.dated) == (
        wanted.facts,
        wanted.horizon,
        wanted.today,
        wanted.dated,
    )
    with pytest.raises(DamagedFileError):
        load(given, "0" * 64)


def test_nothing_is_kept_when_a_check_stops_training(storage: Storage) -> None:
    got = freeze(storage, storage.prepared(SMALL))
    assert got.dataset is None
    assert "/set" not in storage.files


def test_a_dated_dataset_keeps_the_day_of_each_outcome(storage: Storage) -> None:
    past = history(gather(asked(STAFFED)), 90)
    found, size = save(past, FilePass.model_validate(storage.given("dated")))
    assert load(FilePass.model_validate(storage.given("dated", size)), found).rows.equals(past.rows)


def test_a_dataset_of_another_version_is_refused(storage: Storage, monkeypatch: pytest.MonkeyPatch) -> None:
    made = freeze(storage, storage.prepared(LATE)).dataset
    monkeypatch.setattr("churngrid_engine.dataset.PREPARE_VERSION", 2)
    with pytest.raises(CannotDoError, match="another version"):
        load(FilePass.model_validate(storage.given("set", made.size)), made.fingerprint)


def test_a_dataset_that_is_described_in_another_way_is_damaged(
    storage: Storage, monkeypatch: pytest.MonkeyPatch
) -> None:
    past = history(gather(asked(LATE)), 30)
    for about in (b"[]", b"{", b"null", b"{}"):
        with monkeypatch.context() as other:
            other.setattr("churngrid_engine.dataset._described", lambda _, about=about: about)
            found, size = save(past, FilePass.model_validate(storage.given("odd")))
            with pytest.raises(DamagedFileError):
                load(FilePass.model_validate(storage.given("odd", size)), found)


def test_a_long_text_is_cut_and_nothing_fails(storage: Storage) -> None:
    long = copy.deepcopy(SMALL)
    used = {c["name"] for c in long["map"]["columns"] if c["use"] == "use"}
    columns = long["tables"][0]["columns"]
    place = next(i for i, c in enumerate(columns) if c["type"] == "category" and c["name"] in used)
    for row in long["tables"][0]["rows"]:
        row[place] = "x" * 5000
    seen = ask(FactsPreview, {"do": "preview", "data": storage.prepared(long), "records": []})
    assert "x" * 200 in seen.rows[0].model_dump()["values"]


def test_a_fingerprint_is_of_what_the_facts_mean() -> None:
    past = history(gather(asked(LATE)), 30)
    named = (past.facts[0].model_copy(update={"label": "Another"}), *past.facts[1:])
    changed = [replace(past, horizon=60), replace(past, dated=False), replace(past, facts=named)]
    assert len({fingerprint(one) for one in [past, *changed]}) == 4


def test_a_fingerprint_is_of_what_the_rows_hold() -> None:
    rows = pl.DataFrame({RECORD: ["a", "b"], AS_OF: [date(2026, 1, 1)] * 2, "n": [1.0, None], "t": ["x", ""]})

    def of(rows: pl.DataFrame) -> str:
        return fingerprint(History((), rows, 90, date(2026, 1, 1), True))

    seen = {
        of(rows),
        of(rows.with_columns(n=pl.Series([1.0, 0.0]))),
        of(rows.with_columns(t=pl.Series(["x", None]))),
        of(rows.with_columns(t=pl.Series(["", "x"]))),
        of(rows.with_columns(record_id=pl.Series(["ab", ""]))),
        of(rows.with_columns(as_of=pl.Series([date(2026, 1, 2)] * 2))),
        of(rows.rename({"n": "m"})),
        of(rows.reverse()),
    }
    assert len(seen) == 8
    assert of(rows.clone()) == of(rows)


def test_does_nothing_it_was_not_built_for() -> None:
    with pytest.raises(CannotDoError, match="does not know how"):
        run({"do": "delete"}, lambda _: None)


def test_as_the_service_runs_it(storage: Storage) -> None:
    """In a process of its own, with days as text and one line for each event."""
    body = json.dumps({"do": "check", "data": storage.prepared(SMALL)})
    limits = [str(4 * 1024**3), "60"]
    command = [sys.executable, "-m", "churngrid_service.work", "churngrid_engine.prepare.jobs:run", *limits]
    done = subprocess.run(command, input=body, capture_output=True, text=True, timeout=60)  # noqa: S603
    events = [json.loads(line) for line in done.stdout.splitlines()]
    assert [event["type"] for event in events] == ["progress", "done"], done.stderr
    first = events[-1]["result"]["checks"][0]
    assert first == {"code": "records", "level": "stop", "found": 39, "needed": 100}
