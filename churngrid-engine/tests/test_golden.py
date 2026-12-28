"""The same facts as the prototype, for its made-up companies. `scripts/golden.mjs` writes them down.

The two are kept the same, down to the words for each fact. A change to either is a change to both."""

from typing import Any

import numpy as np
import pytest
from golden import CASES, asked

from churngrid_engine.facts import AS_OF, OUTCOME, RECORD, Facts
from churngrid_engine.prepare import everyone, gather, history, prepare


def same(facts: Facts, wanted: list[list[Any]], case: dict[str, Any], skip: int) -> None:
    for i, (fact, told) in enumerate(zip(facts.facts, case["facts"], strict=True)):
        kind = told["kind"]
        assert (fact.label, fact.kind) == (told["label"], kind)
        got, expected = facts.rows[fact.key].to_list(), [row[skip + i] for row in wanted]
        if kind == "category":
            assert got == expected, fact.label
        else:
            made = np.array(
                [[np.nan if v is None else v for v in column] for column in (got, expected)], float
            )
            np.testing.assert_allclose(made[0], made[1], rtol=1e-8, atol=1e-9, err_msg=fact.label)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_rows_to_learn_from(case: dict[str, Any]) -> None:
    made = history(gather(asked(case)), case["horizon"])
    wanted = sorted(case["past"], key=lambda row: (row[0], row[1]))
    assert [(r, str(d), y) for r, d, y in made.rows.select(RECORD, AS_OF, OUTCOME).iter_rows()] == [
        tuple(row[:3]) for row in wanted
    ]
    same(made, wanted, case, 3)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_everyone_today(case: dict[str, Any]) -> None:
    ready = gather(asked(case))
    made = prepare(ready, everyone(ready), now=True)
    wanted = sorted(case["now"], key=lambda row: row[0])
    assert made.rows[RECORD].to_list() == [row[0] for row in wanted]
    same(made, wanted, case, 1)
