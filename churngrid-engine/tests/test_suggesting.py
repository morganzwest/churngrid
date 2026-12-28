"""The recipe that fits a data map, against the prototype's (T3.4)."""

import re
from dataclasses import replace
from datetime import date
from typing import Any

import polars as pl
import pytest
from firm import BILLS, CALLS, CLIENTS, DETAILS, data_map, recipe
from firm import asked as firm
from golden import CASES, STAFFED, asked

from churngrid_engine.prepare import Asked
from churngrid_engine.prepare.suggesting import describe, suggest
from churngrid_engine.prepare.tables import held


def numbers(text: str) -> list[str]:
    return re.findall(r"\d[\d,]*", text)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_the_same_steps_as_the_prototype(case: dict[str, Any]) -> None:
    given = asked(case)
    made = suggest(given)

    def shape(step: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in step.items() if k not in ("id", "fix")}

    assert [shape(s.model_dump()) for s in made.steps] == [shape(s) for s in case["recipe"]["steps"]]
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
    assert "Join A table that is gone" in [step["title"] for step in told]


def test_without_the_day_of_the_outcome_dated_tables_are_not_used() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": None}
    given = small(map=data_map(outcome=outcome))
    made = suggest(given)
    assert not [s.kind for s in made.steps if s.kind != "join" and getattr(s, "table", None) == BILLS]
    (why,) = (t["why"] for t in describe(replace(given, recipe=made)) if t["title"] == "Join Bills")
    assert "nobody can say which rows came before it" in why


def test_no_more_steps_than_a_recipe_holds(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("churngrid_engine.prepare.suggesting.MOST", 3)
    assert len(suggest(small()).steps) == 3
