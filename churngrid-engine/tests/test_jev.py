"""What Jev said about notes, summed up as of any day (FR-58). Every note here is made up."""

import json
from datetime import date, timedelta
from types import SimpleNamespace
from typing import Any

import polars as pl
import pytest
from churngrid_contract.models import JevAnswers, OneRecord
from firm import CALLS, SHAPES, STEPS, asked, data_map, recipe
from test_records import CALLS_OF_OTHERS, JUNE, TODAY, client, facts, firm

from churngrid_engine.prepare import facts_of_one, gather
from churngrid_engine.prepare.records import notes_of
from churngrid_engine.prepare.steps.jev import short

DAY = timedelta(days=1)
UNHAPPY, TOPIC, URGENCY = range(3)
ASKS: list[dict[str, Any]] = [
    {"ask": "yes_no", "choices": []},
    {"ask": "choice", "choices": ["Price", "Service", "Other"]},
    {"ask": "score", "choices": ["Can wait", "This week", "Today", "Now", "Stopped"]},
]


@pytest.fixture(autouse=True)
def with_notes(monkeypatch: pytest.MonkeyPatch) -> None:
    name, types = SHAPES[CALLS]
    monkeypatch.setitem(SHAPES, CALLS, (name, {**types, "note": "text"}))


def step(which: int, **more: Any) -> dict[str, Any]:
    asks = {"table": CALLS, "column": "note", "name": "Mood", "question": "Is it?", "model": "m", "days": 90}
    return {"kind": "jev", **asks, **ASKS[which], **more}


def answers(said: dict[str, int], to: str = "s1") -> list[JevAnswers]:
    given = {"step": to, "answers": {short(note): value for note, value in said.items()}}
    return [JevAnswers.model_validate_json(json.dumps(given))]


def told(which: int, said: dict[str, int], notes: Any, *days: date) -> list[Any]:
    calls = [{"firm": "Firm 1", "on": on, "minutes": 1, "note": note} for on, note in notes]
    only = recipe([step(which), {"kind": "join", "table": CALLS}])
    made = facts(firm([client(1)], calls=calls), *days, recipe=only, notes=notes_of(answers(said)))
    return next(values for key, values in made.items() if ":jev:" in key)


def test_only_notes_from_the_days_before_count() -> None:
    notes = [
        (JUNE - 91 * DAY, "too old"),
        (JUNE - 90 * DAY, "bad"),
        (JUNE - DAY, "good"),
        (JUNE, "bad"),
        (JUNE + DAY, "bad"),
    ]
    said = {"too old": 1, "bad": 1, "good": 0}
    assert told(UNHAPPY, said, notes, JUNE, JUNE + DAY) == [0.5, 0.5]


def test_a_note_without_an_answer_is_left_out_and_with_none_left_it_is_unknown() -> None:
    notes = [(TODAY - DAY, "bad"), (TODAY - DAY, "never read"), (TODAY - DAY, None)]
    assert told(UNHAPPY, {"bad": 1}, notes) == [1]
    assert told(UNHAPPY, {}, notes) == [None]
    assert told(UNHAPPY, {"bad": 1}, []) == [None]
    assert told(TOPIC, {}, notes) == [None]


def test_levels_count_from_one_and_the_most_frequent_answer_wins() -> None:
    notes = [(TODAY - n * DAY, note) for n, note in enumerate(["a", "b", "b", "c"], 1)]
    assert told(URGENCY, {"a": 0, "b": 4, "c": 1}, notes) == [pytest.approx((1 + 5 + 5 + 2) / 4)]
    assert told(TOPIC, {"a": 0, "b": 2, "c": 1}, notes) == ["Other"]
    # Two are as frequent, and the first of them counts
    assert told(TOPIC, {"a": 1, "b": 2, "c": 1}, notes) == ["Service"]


def test_blanks_around_a_note_change_nothing_about_which_note_it_is() -> None:
    assert told(UNHAPPY, {"bad": 1}, [(TODAY - DAY, "\u00a0 bad\r\n")]) == [1]
    # The app has a test with the same text and the same number
    assert short("Zoë rang, again") == "4e0a6b65701f9dfc"


def test_a_note_that_is_written_later_was_not_known_before() -> None:
    """Such as what it says in the end, which is there once a ticket is closed."""
    days = [TODAY - n * DAY for n in range(1, 200)]
    late = [None if (TODAY - day).days < 30 else "bad" for day in days]
    seldom = ["bad" if n % 2 else None for n in range(len(days))]
    for notes, known in ((late, TODAY), (seldom, None)):
        calls = [
            {"firm": "Firm 1", "on": on, "minutes": 1, "note": note}
            for on, note in zip(days, notes, strict=True)
        ]
        only = recipe([step(UNHAPPY), {"kind": "join", "table": CALLS}])
        ready = gather(asked(TODAY, firm([client(1)], calls=calls), recipe=only))
        assert next(f.known_from for f in ready.facts if ":jev:" in f.key) == known


def test_every_question_is_a_fact_of_its_own() -> None:
    steps = [step(UNHAPPY), step(UNHAPPY, question="Is it not?", name="Calm"), step(TOPIC), step(URGENCY)]
    ready = gather(asked(TODAY, firm([client(1)]), recipe=recipe([*steps, *STEPS])))
    made = {f.key: f for f in ready.facts if ":jev:" in f.key}
    assert len(made) == len(steps)
    assert [(f.label, str(f.kind), str(f.unit)) for f in made.values()] == [
        ("Mood (share of notes)", "number", "share"),
        ("Calm (share of notes)", "number", "share"),
        ("Mood", "category", "none"),
        ("Mood (average)", "number", "none"),
    ]


@pytest.mark.parametrize(("which", "wanted"), [(UNHAPPY, 1.0), (TOPIC, "Service"), (URGENCY, 2.0)])
def test_one_record_alone_gets_the_same_answer(which: int, wanted: Any) -> None:
    name, types = SHAPES[CALLS]
    clients, kinds = SHAPES[data_map().main]
    shapes = [
        SimpleNamespace(
            table=t, name=n, columns=[SimpleNamespace(name=c, type=k) for c, k in columns.items()]
        )
        for t, n, columns in ((data_map().main, clients, kinds), (CALLS, name, types))
    ]
    only = recipe([step(which), {"kind": "join", "table": CALLS}])
    calls = [{"firm": "Firm 1", "on": str(TODAY - DAY), "note": "bad"}]
    one = OneRecord.model_validate(
        {
            "record_id": "R1",
            "record": {"name": "Firm 1", "since": "2020-01-01"},
            "related": [{"table": CALLS, "rows": calls, "first": date(2015, 1, 1)}],
            "jev": [each.model_dump() for each in answers({"bad": 1})],
        }
    )
    joins = [j for j in data_map().joins if j.table == CALLS]
    made, _ = facts_of_one(data_map(joins=joins), only, shapes, one, TODAY, [])
    key = next(f.key for f in made.facts if ":jev:" in f.key)
    assert made.rows[key].to_list() == [wanted]
    among = told(which, {"bad": 1}, [(TODAY - DAY, "bad")])
    assert among == [wanted]
    assert made.rows[key].dtype == (pl.String if which == TOPIC else pl.Float64)


def test_the_tables_of_the_others_have_no_notes() -> None:
    assert all("note" not in row for row in CALLS_OF_OTHERS)
