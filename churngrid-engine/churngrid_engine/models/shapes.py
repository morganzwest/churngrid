"""What each fact was like in the rows a version learned from: enough to notice a change, and never a row."""

import math
from collections.abc import Sequence

import numpy as np
import polars as pl
from churngrid_contract.base import Message
from churngrid_contract.models import Fact

from .encoding import shared_values


class Known(Message):
    """`shares`: one for each group that `cuts` make, or for each of `values` and one for all others. The last
    is for unknown."""

    # Rounded up, so that it is nobody's own number (T-19). Null for a category
    highest: float | None
    # Between them lie all but the most unusual values
    low: float | None
    high: float | None
    cuts: list[float]
    values: list[str]
    shares: list[float]


def rounded(value: float, digits: int, how=round) -> float:
    if value == 0 or not math.isfinite(value):
        return 0.0
    size = 10.0 ** (math.floor(math.log10(abs(value))) - digits + 1)
    # Through text, because 3 * 0.1 is not 0.3 to a computer
    return float(f"{how(value / size) * size:.{digits}g}")


def known(facts: Sequence[Fact], rows: pl.DataFrame) -> list[Known]:
    return [_known(fact, rows) for fact in facts]


def _known(fact: Fact, rows: pl.DataFrame) -> Known:
    highest = low = high = None
    cuts: list[float] = []
    values: list[str] = []
    if fact.kind == "category":
        values = shared_values(rows, fact.key)
    elif len(sure := rows[fact.key].drop_nulls()):
        highest = rounded(float(sure.max()), 2, math.ceil)
        low, high = (rounded(float(sure.quantile(q)), 2) for q in (0.02, 0.98))
        cuts = [0.5]
        if fact.kind == "number":
            cuts = sorted({rounded(float(sure.quantile(i / 7)), 3) for i in range(1, 7)})
    empty = Known(highest=highest, low=low, high=high, cuts=cuts, values=values, shares=[])
    return empty.model_copy(update={"shares": shares(fact, empty, rows).tolist()})


def shares(fact: Fact, like: Known, rows: pl.DataFrame) -> np.ndarray:
    """What share of the rows falls in each group. Blanks are a group of their own (FR-97)."""
    column = rows[fact.key]
    if fact.kind == "category":
        counts = [(column == value).sum() for value in like.values]
        counts.append(len(column) - column.null_count() - sum(counts))
    else:
        place = np.searchsorted(like.cuts, column.drop_nulls().to_numpy(), side="left")
        counts = np.bincount(place, minlength=len(like.cuts) + 1).tolist()
    return np.array([*counts, column.null_count()]) / max(1, len(column))
