"""Facts as the numbers a method works with. A bundle keeps no more of the training rows."""

import math
from collections.abc import Sequence

import numpy as np
import polars as pl
from churngrid_contract.base import Message
from churngrid_contract.models import Fact

from churngrid_engine.facts import RECORD

# A category is only named where this many records share it, and no number is kept from further out than this
# many records are, so that nothing in a bundle points at somebody (T-19)
SHARED_BY = 10
MOST_VALUES = 40
# A longer one is a sentence and not a category
LONGEST = 200
# Far inside what a method can count with. Beyond it a number is a slip of the hand
LARGEST = 1e30


class Spread(Message):
    """Where the numbers of a fact lie, and how finely they are told apart."""

    low: float
    high: float
    step: float


class Encoded(Message):
    """One number that the method sees: whether a category has the value `is_value`, or a number itself."""

    fact: int
    is_value: str | None
    spread: Spread | None


def shared_values(rows: pl.DataFrame, key: str) -> list[str]:
    """The names of a category that enough records share, the most common first."""
    counts = (
        rows.select(RECORD, pl.col(key).alias("value"))
        .drop_nulls("value")
        .group_by("value")
        .agg(pl.col(RECORD).n_unique().alias("records"))
        .filter(pl.col("records") >= SHARED_BY, pl.col("value").str.len_chars() <= LONGEST)
        .sort(["records", "value"], descending=[True, False])
    )
    return counts["value"].head(MOST_VALUES).to_list()


def spread(rows: pl.DataFrame, key: str) -> Spread | None:
    """None when too few records have a number, or nearly all have the same one."""
    each = (
        rows.select(RECORD, pl.col(key).clip(-LARGEST, LARGEST).alias("value"))
        .drop_nulls("value")
        .group_by(RECORD)
        .agg(low=pl.min("value"), high=pl.max("value"))
    )
    if each.height < SHARED_BY:
        return None
    low, high = (float(each[end].sort(descending=end == "high")[SHARED_BY - 1]) for end in ("low", "high"))
    if low >= high:
        return None
    found = Spread(low=low, high=high, step=10.0 ** (math.floor(math.log10(high - low)) - 2))
    low, high = rough(np.array([low, high]), found).tolist()
    return found.model_copy(update={"low": low, "high": high})


def encoding(facts: Sequence[Fact], rows: pl.DataFrame) -> list[Encoded]:
    """Facts that say nothing, or something about a few records only, get no column."""
    found = []
    for place, fact in enumerate(facts):
        if fact.kind == "category":
            values = shared_values(rows, fact.key)
            found += [Encoded(fact=place, is_value=value, spread=None) for value in values]
        elif numbers := spread(rows, fact.key):
            found.append(Encoded(fact=place, is_value=None, spread=numbers))
    return found


def rough(values: np.ndarray, like: Spread) -> np.ndarray:
    """Three digits that count, of the number or of how far they lie apart, whichever is finer. A method draws
    its lines at values that it has seen, so none of them may be exactly what one record had (T-19)."""
    values = np.clip(values, like.low, like.high)
    with np.errstate(divide="ignore", invalid="ignore"):
        size = np.minimum(10.0 ** (np.floor(np.log10(np.abs(values))) - 2), like.step)
        return np.where(values == 0, values, np.round(values / size) * size)


def encode(columns: Sequence[Encoded], facts: Sequence[Fact], rows: pl.DataFrame) -> np.ndarray:
    """One column for each `Encoded`. Unknown is NaN, which is not the same as any other value (FR-54)."""
    made = np.full((rows.height, len(columns)), math.nan, dtype=np.float32)
    named: dict[int, dict[str | None, int]] = {}
    for at, column in enumerate(columns):
        if column.spread is None:
            named.setdefault(column.fact, {})[column.is_value] = at
        else:
            numbers = rows[facts[column.fact].key].cast(pl.Float64).to_numpy()
            made[:, at] = rough(numbers, column.spread)
    # Each category is read once, not once for each of its values, or a single score takes too long (NFR-1)
    for fact, places in named.items():
        values = rows[facts[fact].key].to_list()
        known = [row for row, value in enumerate(values) if value is not None]
        made[np.ix_(known, list(places.values()))] = 0
        ones = [(row, places[value]) for row, value in enumerate(values) if value in places]
        if ones:
            made[tuple(zip(*ones, strict=True))] = 1
    return made
