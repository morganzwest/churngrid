"""What each fact was like in the rows a version learned from: enough to notice a change, and never a row."""

import math
import sys
from collections.abc import Sequence

import numpy as np
import polars as pl
from churngrid_contract.base import Message
from churngrid_contract.models import Fact

from churngrid_engine.facts import AS_OF, RECORD

from .encoding import rough, shared_values, spread


class Known(Message):
    """`shares`: one for each group that `cuts` make, or for each of `values` and one for all others. The last
    is for unknown."""

    # Nothing was above this. Coarse, so that it is nobody's own number (T-19). Null for a category, or when
    # few records have one
    highest: float | None
    # Between them lie all but the most unusual values
    low: float | None
    high: float | None
    cuts: list[float]
    values: list[str]
    shares: list[float]
    # How many different records the shares are of
    records: int


def not_above(value: float) -> float:
    """The next number up with one digit: 37 gives 40, and 40 gives 50, or it would be somebody's own."""
    if value == 0:
        return 0.0
    step = max(10.0 ** math.floor(math.log10(abs(value))), sys.float_info.min)
    above = math.floor(value / step) + 1
    # 0.3 / 0.1 is a little less than three
    if float(f"{above * step:.0e}") <= value:
        above += 1
    return min(float(f"{above * step:.0e}"), sys.float_info.max)


def known(facts: Sequence[Fact], rows: pl.DataFrame) -> list[Known]:
    return [_known(fact, rows) for fact in facts]


def _known(fact: Fact, rows: pl.DataFrame) -> Known:
    highest = low = high = None
    cuts: list[float] = []
    values: list[str] = []
    if fact.kind == "category":
        values = shared_values(rows, fact.key)
    elif fact.kind == "yes_no":
        highest, low, high, cuts = 1.0, 0.0, 1.0, [0.5]
    elif numbers := spread(rows, fact.key):
        sure = rows[fact.key].drop_nulls()
        highest = not_above(float(sure.max()))
        asked = [0.02, 0.98, *(i / 7 for i in range(1, 7))]
        low, high, *cuts = rough(np.array([sure.quantile(q) for q in asked]), numbers).tolist()
        cuts = sorted(set(cuts))
    empty = Known(highest=highest, low=low, high=high, cuts=cuts, values=values, shares=[], records=0)
    # Blank for everybody before its table began, which it will never be again
    began = rows.filter(pl.col(fact.key).is_not_null())[AS_OF].min()
    since = rows if began is None else rows.filter(pl.col(AS_OF) >= began)
    found = {"shares": shares(fact, empty, since).tolist(), "records": since[RECORD].n_unique()}
    return empty.model_copy(update=found)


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
