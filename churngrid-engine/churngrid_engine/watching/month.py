"""Who came and who left in one month (FR-160)."""

from datetime import date
from typing import Any

import polars as pl

from churngrid_engine.facts import HAPPENED, RECORD

# Everybody who left counts, and this many of them are named
WHO = 5000


def month(records: pl.DataFrame, first: date, last: date, paid: bool, dated: bool) -> dict[str, Any]:
    """`records` has `began` for each. Someone without that day has been there all along, and someone who
    left before it says nothing that can be right. `paid` and `dated`: a column says what they pay, and when
    they began. The money is what they pay today, so all four figures add up."""
    began, gone = pl.col("began"), pl.col(HAPPENED)
    sound = records.filter((began.is_null() | gone.is_null() | (gone >= began)).fill_null(True))
    fee = pl.when(pl.col("money") > 0).then("money")

    def many(which: pl.Expr) -> dict[str, Any]:
        rows = sound.filter(which)
        return {"records": rows.height, "money": float(rows.select(fee).to_series().sum()) if paid else None}

    def there(by: pl.Expr, until: pl.Expr) -> pl.Expr:
        return (began.is_null() | by) & (gone.is_null() | until)

    left = gone.is_between(first, last)
    came = began.is_between(first, last).fill_null(False)
    who = (
        sound.filter(left)
        .select(
            RECORD,
            "name",
            pl.col(HAPPENED).alias("day"),
            fee.alias("money"),
            came.alias("joined"),
        )
        .sort(["money", "day", RECORD], descending=[True, False, False], nulls_last=True)
    )
    return {
        "before": many(there(began < first, gone >= first)),
        "after": many(there(began <= last, gone > last)),
        "joined": many(came) if dated else None,
        "left": many(left),
        "who": who.head(WHO).to_dicts(),
    }
