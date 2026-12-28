"""Facts as the numbers a method works with. A bundle keeps no more of the training rows."""

import math
from collections.abc import Sequence

import numpy as np
import polars as pl
from churngrid_contract.base import Message
from churngrid_contract.models import Fact

from churngrid_engine.facts import RECORD

# A category is only named where this many records share it, so that no name points at somebody (T-19)
SHARED_BY = 10
MOST_VALUES = 40


class Encoded(Message):
    """One number that the method sees. `is_value`: whether a category has this value."""

    fact: int
    is_value: str | None


def shared_values(rows: pl.DataFrame, key: str) -> list[str]:
    """The names of a category that enough records share, the most common first."""
    counts = (
        rows.select(RECORD, pl.col(key).alias("value"))
        .drop_nulls("value")
        .group_by("value")
        .agg(pl.col(RECORD).n_unique().alias("records"))
        .filter(pl.col("records") >= SHARED_BY)
        .sort(["records", "value"], descending=[True, False])
    )
    return counts["value"].head(MOST_VALUES).to_list()


def encoding(facts: Sequence[Fact], rows: pl.DataFrame) -> list[Encoded]:
    found = []
    for place, fact in enumerate(facts):
        values = shared_values(rows, fact.key) if fact.kind == "category" else [None]
        found += [Encoded(fact=place, is_value=value) for value in values]
    return found


def rough(values: np.ndarray) -> np.ndarray:
    """Three digits that count, the same for learning and for scoring. A method draws its lines at values that
    it has seen, so none of them may be exactly what one record had (T-19)."""
    with np.errstate(divide="ignore", invalid="ignore"):
        size = 10.0 ** (np.floor(np.log10(np.abs(values))) - 2)
        return np.where(values == 0, values, np.round(values / size) * size)


def encode(columns: Sequence[Encoded], facts: Sequence[Fact], rows: pl.DataFrame) -> np.ndarray:
    """One column for each `Encoded`. Unknown is NaN, which is not the same as any other value (FR-54)."""
    made = np.empty((rows.height, len(columns)), dtype=np.float32)
    for at, column in enumerate(columns):
        values = rows[facts[column.fact].key]
        if column.is_value is not None:
            values = values == column.is_value
        numbers = values.cast(pl.Float64).fill_null(math.nan).to_numpy()
        made[:, at] = numbers if column.is_value is not None else rough(numbers)
    return made
