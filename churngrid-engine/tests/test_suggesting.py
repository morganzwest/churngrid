"""The recipe that fits a data map, against the prototype's (T3.4)."""

import re
from dataclasses import replace
from datetime import date
from types import SimpleNamespace
from typing import Any

import polars as pl
import pytest
from churngrid_contract.models import Recipe
from firm import BILLS, CALLS, CLIENTS, DETAILS, data_map, recipe
from firm import asked as firm
from golden import CASES, STAFFED, asked

from churngrid_engine.prepare import Asked, everyone, gather, prepare
from churngrid_engine.prepare.steps.tenure import Tenure
from churngrid_engine.prepare.suggesting import COMPANY_NUMBER, describe, suggest
from churngrid_engine.prepare.tables import frame_of, held


def numbers(text: str) -> list[str]:
    return re.findall(r"\d[\d,]*", text)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_the_same_steps_as_the_prototype(case: dict[str, Any]) -> None:
    given = asked(case)
    made = suggest(given)

    def shape(step: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in step.items() if k not in ("id", "fix")}

    assert [shape(s.model_dump(exclude_unset=True)) for s in made.steps] == [
        shape(s) for s in case["recipe"]["steps"]
    ]
    # What it counts is the same too, apart from the words around it
    told = describe(asked(case, recipe=made))
    for got, wanted in zip(told, case["suggested"], strict=True):
        assert got["step"]["on"] == wanted["on"]
        if got["step"]["kind"] in ("dedupe", "tidy_ids", "join", "dates"):
            assert numbers(got["why"]) == numbers(wanted["why"]), got["title"]


def test_which_spelling_stays() -> None:
    (step,) = (s for s in suggest(asked(STAFFED)).steps if s.kind == "spellings")
    # The prototype also counts the one that stays
    assert {f.was: f.becomes for f in step.fix} == {
        "RETAIL": "Retail",
        "retail": "Retail",
        "Tech": "Technology",
        "health": "Health",
    }


def test_a_spelling_kept_apart_is_not_counted_as_merged() -> None:
    def said(*kept: str) -> tuple[str, int | None]:
        made = suggest(asked(STAFFED)).model_dump()
        for step in made["steps"]:
            for fix in step.get("fix", []):
                if fix["was"] in kept:
                    fix["becomes"] = fix["was"]
        told = describe(asked(STAFFED, recipe=Recipe.model_validate(made)))
        (line,) = (line for line in told if line["step"]["kind"] == "spellings")
        return line["why"], line["count"]

    assert said() == ("4 variations merged across 4 rows.", 4)
    assert said("RETAIL")[0].startswith("3 variations merged")
    assert said("RETAIL", "retail", "Tech", "health") == ("Every spelling stays as it is.", 0)


def test_a_start_that_ends_with_since_is_not_said_twice() -> None:
    def called(start: str) -> str:
        made = Tenure().fact(SimpleNamespace(id="s1"), small(map=data_map(start=start)))  # type: ignore[arg-type]
        assert made
        return made.label

    assert called("client_since") == "Months since the start"
    assert called("joined_on") == "Months since joined on"


def test_what_is_known_afterwards_is_never_suggested() -> None:
    key = STAFFED["map"]["joins"][2]["table"]
    given = asked(STAFFED)
    table = given.tables[key]
    (frame,) = table.copies.frames  # type: ignore[attr-defined]
    later = {"leaving_reason": "category", "status": "category"}
    more = frame.with_columns(pl.lit("Yes").alias(name) for name in later)
    changed = held(key, table.name, {**table.types, **later}, [(given.today, more)])

    def details(asked: Asked) -> list[str]:
        return [s.column for s in suggest(asked).steps if s.kind == "lookup"]

    assert details(replace(given, tables={**given.tables, key: changed})) == details(given) != []


TODAY = date(2026, 12, 1)
CLIENT = {"id": "R1", "name": "Firm 1", "ref": "DEMO-01", "sector": "Law", "since": date(2025, 1, 1)}


def small(**changed: Any) -> Asked:
    bills = [{"ref": ref, "sent": date(2026, 1, 1), "amount": 1} for ref in ("DEMO-01", "demo 1")]
    rows = {CLIENTS: [CLIENT], BILLS: bills, DETAILS: [], CALLS: []}
    return firm(TODAY, {table: [(TODAY, some)] for table, some in rows.items()}, **changed)


def test_what_a_step_finds_is_what_the_recipe_does() -> None:
    """Without tidying, the join does not say that it found more."""

    def counts(tidy: bool) -> list[Any]:
        steps = [{"kind": "tidy_ids", "on": tidy}, {"kind": "join", "table": BILLS}]
        return [told["count"] for told in describe(small(recipe=recipe(steps)))]

    # The step itself says what it would do
    assert (counts(True), counts(False)) == ([1, 2], [1, 1])


def test_a_table_that_was_switched_off_may_be_gone() -> None:
    joins = [j.model_copy(update={"on": j.table != BILLS}) for j in data_map().joins]
    given = small(map=data_map().model_copy(update={"joins": joins}))
    tables = {table: held for table, held in given.tables.items() if table != BILLS}
    told = describe(replace(given, tables=tables))
    assert "Join A table that has gone" in [step["title"] for step in told]


def test_without_the_day_of_the_outcome_dated_tables_are_not_used() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": None}
    given = small(map=data_map(outcome=outcome))
    made = suggest(given)
    assert not [s.kind for s in made.steps if s.kind != "join" and getattr(s, "table", None) == BILLS]
    (why,) = (t["why"] for t in describe(replace(given, recipe=made)) if t["title"] == "Join Bills")
    assert "nobody can say which rows came before it" in why


@pytest.mark.parametrize(
    ("column", "kind", "says", "left_out"),
    [
        ("status", "category", ["Paid", "Unpaid"], True),
        ("Payment state", "category", ["Settled", "Overdue"], True),
        ("Paid?", "yes_no", [True, False], True),
        # Nobody has paid yet, and some will
        ("status", "category", ["Unpaid", "Unpaid"], False),
        # These say something else
        ("status", "category", ["Sent", "Draft"], None),
        ("paid_late", "yes_no", [True, False], None),
        ("colour", "category", ["Paid", "Unpaid"], None),
    ],
)
def test_what_says_that_a_bill_is_paid(
    column: str, kind: str, says: list[Any], left_out: bool | None
) -> None:
    """One of the two bills has no day, and the column says of it what comes first."""
    types = {"ref": "id", "sent": "date", "due": "date", "paid": "date", column: kind}
    rows = [
        {"ref": "DEMO-01", "sent": "2026-11-01", "due": "2026-11-01", "paid": paid, column: said}
        for paid, said in zip([None, "2026-11-11"], says, strict=True)
    ]
    given = small()
    bills = held(BILLS, "Bills", types, [(TODAY, frame_of(rows, types))])
    given = replace(given, tables={**given.tables, BILLS: bills})
    given = replace(given, recipe=suggest(given))
    (late,) = (s for s in given.recipe.steps if s.kind == "late")
    assert late.status == (None if left_out is None else column)
    ready = gather(given)
    fact = prepare(ready, everyone(ready), now=True).rows[f"{BILLS}:late:paid:180"]
    assert fact.to_list() == [10 if left_out else (30 + 10) / 2]


def test_no_more_steps_than_a_recipe_holds(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("churngrid_engine.prepare.suggesting.MOST", 3)
    assert len(suggest(small()).steps) == 3


@pytest.mark.parametrize(
    ("column", "is_one"),
    [
        ("Company Number", True),
        ("company_no", True),
        ("CompanyRegNo", True),
        ("Companies House No", True),
        ("CRN", True),
        ("Registration number", True),
        ("company_name", False),
        ("Company Notes", False),
        ("Registration date", False),
        ("mcrnt", False),
    ],
)
def test_a_column_of_company_numbers_is_known_by_its_name(column: str, is_one: bool) -> None:
    assert bool(re.search(COMPANY_NUMBER, column, re.IGNORECASE)) is is_one
