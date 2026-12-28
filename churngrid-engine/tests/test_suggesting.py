"""The recipe that fits a data map, against the prototype's (T3.4)."""

import re
from typing import Any

import pytest
from golden import CASES, STAFFED, asked

from churngrid_engine.prepare.suggesting import describe, suggest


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
    details = STAFFED["map"]["joins"][2]["table"]
    types = {
        "company_no": "id",
        "service_tier": "category",
        "leaving_reason": "category",
        "status": "category",
    }
    given = asked(STAFFED)
    table = given.tables[details]
    table.types.clear()  # type: ignore[attr-defined]
    table.types.update(types)  # type: ignore[attr-defined]
    found = [s.column for s in suggest(given).steps if s.kind == "lookup"]
    assert found == ["service_tier"]
