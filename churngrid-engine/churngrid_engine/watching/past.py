"""Whether past scores came true (FR-96)."""

from datetime import date, timedelta
from typing import Any

import polars as pl

from churngrid_engine.facts import HAPPENED, RECORD


def over(as_of: date, horizon: int, until: date) -> bool:
    """Whether the data goes on for long enough to know what happened to everybody."""
    return as_of + timedelta(days=horizon) <= until


def came_true(
    scores: pl.DataFrame, records: pl.DataFrame, as_of: date, horizon: int, high: float
) -> dict[str, Any]:
    """`scores` has `probability` for each record of a run. Someone who had left by that day, although nobody
    knew it yet, counts for neither side, as in training."""
    both = scores.join(records.select(RECORD, HAPPENED), on=RECORD, how="inner")
    seen = both.filter(pl.col(HAPPENED).is_null() | (pl.col(HAPPENED) > as_of)).with_columns(
        left=(pl.col(HAPPENED) <= as_of + timedelta(days=horizon)).fill_null(False),
        high=pl.col("probability") >= high,
    )
    return {
        "scored": seen.height,
        "expected": float(seen["probability"].sum()),
        "left": int(seen["left"].sum()),
        "high": int(seen["high"].sum()),
        "high_left": seen.filter(pl.col("left") & pl.col("high")).height,
        "gone_from_data": scores.height - both.height,
    }
