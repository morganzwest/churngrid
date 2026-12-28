"""Who came and who left in one month (FR-160)."""

from datetime import date, timedelta

import numpy as np
import polars as pl

from churngrid_engine.facts import HAPPENED, RECORD
from churngrid_engine.watching.month import month

FIRST, LAST = date(2026, 11, 1), date(2026, 11, 30)
NOVEMBER = date(2026, 11, 15)


def records(*rows: tuple[str, date | None, date | None, float | None]) -> pl.DataFrame:
    schema = {RECORD: pl.String, "began": pl.Date, HAPPENED: pl.Date, "money": pl.Float64}
    return pl.DataFrame(list(rows), schema=schema, orient="row").with_columns(name=pl.col(RECORD) + " Ltd")


def test_each_counts_where_it_was() -> None:
    long_ago, later = date(2024, 1, 1), date(2026, 12, 5)
    got = month(
        records(
            ("stays", long_ago, None, 100.0),
            ("left on the first day", long_ago, FIRST, 10.0),
            ("left on the last day", None, LAST, None),
            ("left later", long_ago, later, 1.0),
            ("left before", long_ago, date(2026, 10, 31), 1000.0),
            ("came on the first day", FIRST, None, 200.0),
            ("came and left", NOVEMBER, NOVEMBER, 40.0),
            ("comes later", later, None, 5000.0),
            ("left before it came", NOVEMBER, long_ago, 9000.0),
        ),
        FIRST,
        LAST,
        paid=True,
        dated=True,
    )
    assert got["before"] == {"records": 4, "money": 111}
    assert got["after"] == {"records": 3, "money": 301}
    assert got["joined"] == {"records": 2, "money": 240}
    assert got["left"] == {"records": 3, "money": 50}
    assert [(who[RECORD], who["money"], who["joined"]) for who in got["who"]] == [
        ("came and left", 40, True),
        ("left on the first day", 10, False),
        ("left on the last day", None, False),
    ]
    assert got["who"][1]["name"] == "left on the first day Ltd" and got["who"][1]["day"] == FIRST


def test_what_no_column_says_is_not_a_nought() -> None:
    rows = records(("a", None, None, None), ("b", None, NOVEMBER, None))
    got = month(rows, FIRST, LAST, paid=False, dated=False)
    assert got["joined"] is None
    assert got["before"] == {"records": 2, "money": None}


def test_the_figures_always_add_up() -> None:
    r = np.random.default_rng(3)
    for _ in range(50):

        def some(share: float) -> list[date | None]:
            days = r.integers(0, 120, 60)
            return [
                FIRST - timedelta(days=45) + timedelta(days=int(d)) if r.random() < share else None
                for d in days
            ]

        fees = [float(f) if r.random() < 0.8 else None for f in r.integers(-5, 500, 60)]
        rows = zip([str(n) for n in range(60)], some(0.8), some(0.5), fees, strict=True)
        got = month(records(*rows), FIRST, LAST, paid=True, dated=True)
        for what in ("records", "money"):
            assert got["before"][what] + got["joined"][what] == got["after"][what] + got["left"][what]
        assert len(got["who"]) == got["left"]["records"]
