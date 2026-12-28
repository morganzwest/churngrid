"""Whether past scores came true, and whether the data has changed (FR-96, FR-97)."""

from datetime import date

import numpy as np
import polars as pl
import pytest
from models.made_up import FACTS, fact, history

from churngrid_engine.facts import AS_OF, HAPPENED, RECORD
from churngrid_engine.models.shapes import known
from churngrid_engine.watching.drift import drift
from churngrid_engine.watching.past import came_true, over

RUN = date(2026, 1, 1)


def test_expected_and_left() -> None:
    scores = pl.DataFrame({RECORD: list("abcdef"), "probability": [0.9, 0.8, 0.3, 0.2, 0.5, 0.1]})
    days = {"a": date(2026, 4, 1), "b": date(2026, 4, 2), "c": date(2026, 1, 2), "d": None, "e": RUN}
    records = pl.DataFrame({RECORD: list(days), HAPPENED: list(days.values())})
    assert came_true(scores, records, RUN, 90, 0.8) == {
        "scored": 4,
        "expected": pytest.approx(2.2),
        "left": 2,
        "high": 2,
        "high_left": 1,
        "gone_from_data": 1,
    }


def test_only_once_the_window_has_passed() -> None:
    assert over(RUN, 90, date(2026, 4, 1)) and not over(RUN, 90, date(2026, 3, 31))


def test_a_planted_change_is_noticed_and_an_ordinary_month_is_not() -> None:
    past = history(500)
    seen, last = known(past.facts, past.rows), past.rows.filter(pl.col(AS_OF) == past.rows[AS_OF].max())
    ordinary = drift(FACTS, seen, last)
    assert {each["state"] for each in ordinary} == {"steady"}
    assert [each["change"] for each in ordinary] == sorted((e["change"] for e in ordinary), reverse=True)

    def after(**change: pl.Expr) -> dict[str, str]:
        return {each["fact"]: each["state"] for each in drift(FACTS, seen, last.with_columns(**change))}

    others = {each.key: "steady" for each in FACTS}
    assert after(tickets=pl.col("tickets") * 3) == others | {"tickets": "changed"}
    # A source that stopped sending is a change too
    assert after(late=pl.lit(None, pl.Float64)) == others | {"late": "changed"}
    assert after(sector=pl.lit("Shipping")) == others | {"sector": "changed"}


def test_a_table_younger_than_the_history_is_no_change() -> None:
    """Its facts are blank for everybody before it began, and never again."""
    past = history(500)
    late = pl.when(pl.col(AS_OF) >= past.rows[AS_OF].unique().sort()[-8]).then("late")
    rows = past.rows.with_columns(late=late)
    last = rows.filter(pl.col(AS_OF) == rows[AS_OF].max())
    seen = known(past.facts, rows)
    assert {each["state"] for each in drift(FACTS, seen, last)} == {"steady"}
    gone = drift(FACTS, seen, last.with_columns(late=pl.lit(None, pl.Float64)))
    assert (gone[0]["fact"], gone[0]["state"]) == ("late", "changed")


def test_a_few_other_clients_are_no_change() -> None:
    """What never changes for a client was learned from few of them, however many months there were."""
    r, alarms = np.random.default_rng(1), 0
    facts = [fact(f"n{i}", f"N {i}") for i in range(20)]
    for _ in range(60):

        def clients(name: str) -> pl.DataFrame:
            ids = {RECORD: [f"{name}-{i}" for i in range(100)]}
            return pl.DataFrame(ids | {each.key: r.normal(size=100) for each in facts})

        months = pl.DataFrame({AS_OF: [date(2025, month, 1) for month in range(1, 13)]})
        seen = known(facts, clients("old").join(months, how="cross"))
        alarms += any(each["state"] != "steady" for each in drift(facts, seen, clients("new")))
    assert alarms <= 6


def test_few_records_do_not_look_like_a_change() -> None:
    r = np.random.default_rng(1)
    facts = [fact(f"n{i}", f"N {i}") for i in range(20)]

    def rows(many: int) -> pl.DataFrame:
        ids = [f"C-{i}" for i in range(many)]
        return pl.DataFrame(
            {RECORD: ids, AS_OF: [RUN] * many} | {each.key: r.normal(size=many) for each in facts}
        )

    seen = known(facts, rows(5000))
    alarms = [any(each["state"] != "steady" for each in drift(facts, seen, rows(40))) for _ in range(100)]
    assert np.mean(alarms) <= 0.05
    moved = drift(facts, seen, rows(40).with_columns(n0=pl.col("n0") + 2))
    assert (moved[0]["fact"], moved[0]["state"]) == ("n0", "changed")
