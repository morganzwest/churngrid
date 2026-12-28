"""For whom a version is less good (FR-172), on the rows that nobody learned from.

A version can be right about everybody together and wrong about a part. Each group is asked two things: does
it tell those who leave from those who stay as well there as in the other groups of the same fact, and did as
many leave as it said, once what is wrong for everybody alike is taken off? One record is in the test for many
dates, so what its rows say is added up before it counts. Many groups are looked at together, and luck would
make one of them look bad, so the more there are, the clearer each has to be."""

import math
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from itertools import pairwise
from statistics import NormalDist
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from churngrid_engine.facts import OUTCOME, RECORD

from .encoding import SHARED_BY, shared_values
from .judging import ENOUGH_TO_JUDGE, in_tenth
from .methods import sigmoid

# So many facts, and so many of the values of each, the most common first
MOST_FACTS, MOST_GROUPS = 12, 10
# In years, for the time since the start
YEARS = (1, 3)
# The largest and the smallest fifth by money
FIFTHS = (0.2, 0.8)
# Luck alone names any group at all in at most this share of versions
LUCK = 0.05
# Smaller differences are real at best, and change nothing for anybody. The first is one word of `QUALITY`,
# the second a share of how many were expected
WORSE, OFF = 0.10, 0.25


@dataclass(frozen=True)
class Group:
    fact: Fact
    # One value of a category or of a yes or no, or from `low` up to and not including `high`. All blank:
    # those of whom it is not known
    value: str | None
    low: float | None
    high: float | None
    here: np.ndarray


def groups_of(facts: Sequence[Fact], train: pl.DataFrame, test: pl.DataFrame) -> list[list[Group]]:
    """The groups that the data has, fact by fact. Where one ends is decided without a look at the test."""
    made = []
    for fact in sorted(facts, key=lambda fact: not _size_or_time(fact)):
        found = [group for group in _groups(fact, train, test) if _shared(group, test)]
        if len(found) > 1:
            made.append(found)
    return made[:MOST_FACTS]


def _size_or_time(fact: Fact) -> bool:
    return fact.key == "tenure" or (fact.unit == "money" and fact.column is not None)


def _shared(group: Group, test: pl.DataFrame) -> bool:
    """Fewer than this would point at somebody (T-19)."""
    return test[RECORD].filter(pl.Series(group.here)).n_unique() >= SHARED_BY


def _groups(fact: Fact, train: pl.DataFrame, test: pl.DataFrame) -> Iterator[Group]:
    column = test[fact.key]
    if _size_or_time(fact):
        numbers, cuts = column.to_numpy(), _cuts(fact, train)
        # Without a cut, as when nobody had one in training, there is nothing to tell apart
        for low, high in pairwise([None, *cuts, None] if cuts else []):
            # Unknown is in none of them
            here = (numbers >= (-math.inf if low is None else low)) & (
                numbers < (math.inf if high is None else high)
            )
            yield Group(fact, None, low, high, here)
    elif fact.kind == "category":
        for value in shared_values(train, fact.key)[:MOST_GROUPS]:
            yield Group(fact, value, None, None, (column == value).fill_null(False).to_numpy())
    elif fact.kind == "yes_no":
        for value, number in (("Yes", 1), ("No", 0)):
            yield Group(fact, value, None, None, (column == number).fill_null(False).to_numpy())
    else:
        return
    yield Group(fact, None, None, None, column.is_null().to_numpy())


def _cuts(fact: Fact, train: pl.DataFrame) -> list[float]:
    if fact.key == "tenure":
        return [12.0 * years for years in YEARS]
    fifths = [train[fact.key].quantile(share) for share in FIFTHS]
    # Two digits, so that it says little about anybody's own number
    return sorted({float(f"{value:.1e}") for value in fifths if value is not None})


@dataclass(frozen=True)
class _Look:
    """One question about one group, the place of which in the answer is `group`."""

    group: int
    finding: str
    # How often luck alone goes this far
    luck: float
    matters: bool


def by_group(
    facts: Sequence[Fact], train: pl.DataFrame, test: pl.DataFrame, chance: np.ndarray
) -> list[dict[str, Any]]:
    y = test[OUTCOME].to_numpy()
    _, record = np.unique(test[RECORD].to_numpy(), return_inverse=True)

    def many(which: np.ndarray) -> int:
        return len(np.unique(record[which]))

    top, chances = in_tenth(chance), _Chances(chance, y, record)
    shown: list[dict[str, Any]] = []
    looks: list[_Look] = []
    for groups in groups_of(facts, train, test):
        orders = [_order(chance, y, record, group.here) for group in groups]
        for at, group in enumerate(groups):
            here, order = group.here, orders[at]
            others = [other for i, other in enumerate(orders) if i != at and other]
            asked, beside = [], None
            if order and others:
                look, beside = _worse(len(shown), order, others)
                asked.append(look)
            expected, left = float(chance[here].sum()), many(here & y)
            # As many different records as would have left, had it been right
            likely = max(left, expected * many(y) / y.sum())
            if likely >= ENOUGH_TO_JUDGE:
                asked.append(chances.off(len(shown), here, likely))
            looks += asked
            shown.append(
                {
                    "fact": group.fact.key,
                    "label": group.fact.label,
                    "unit": group.fact.unit,
                    "value": group.value,
                    "low": group.low,
                    "high": group.high,
                    "rows": int(here.sum()),
                    "records": many(here),
                    "yes": int(y[here].sum()),
                    "yes_records": left,
                    # Whole, as a chance to the last digit can be one person's
                    "expected": round(expected),
                    "found": round(float((top * y)[here].sum())),
                    "ranking": order.ranking if order else None,
                    "others": beside,
                    "enough": bool(asked),
                    "findings": [],
                    "place": None,
                }
            )
    clear = [look for look in _beyond_luck(looks) if look.matters]
    for place, at in enumerate(dict.fromkeys(look.group for look in clear), 1):
        found = [look.finding for look in clear if look.group == at]
        shown[at] |= {"findings": found, "place": place}
    return shown


def _beyond_luck(looks: Sequence[_Look]) -> list[_Look]:
    """The clearest first, by Holm's rule. It holds whatever the groups have in common."""
    found = []
    for at, look in enumerate(sorted(looks, key=lambda look: look.luck)):
        if look.luck > LUCK / (len(looks) - at):
            break
        found.append(look)
    return found


def _luck(gap: float, doubt: float, records: float) -> float:
    """How often luck alone goes this far to one side. With few records the doubt itself is in doubt, which is
    Student's distribution, here by Wallace's formula."""
    if not doubt:
        return 1.0
    t, n = gap / doubt, records - 1
    far = (8 * n + 1) / (8 * n + 3) * math.sqrt(n * math.log1p(t**2 / n))
    return NormalDist().cdf(-math.copysign(far, t))


@dataclass(frozen=True)
class _Order:
    """How often a pair inside a group is the right way round."""

    ranking: float
    # Rows with a "yes", and how many records those are
    yes: int
    yes_records: int
    # How much each record moves it
    moves: np.ndarray

    @property
    def doubt(self) -> float:
        """Squared, as all of them are added up."""
        return float((self.moves**2).sum())


def _order(chance: np.ndarray, y: np.ndarray, record: np.ndarray, here: np.ndarray) -> _Order | None:
    """None with too few to say."""
    yes, no = here & y, here & ~y
    left = len(np.unique(record[yes]))
    if min(left, len(np.unique(record[no]))) < ENOUGH_TO_JUDGE:
        return None
    above, below = _share_below(chance[yes], chance[no]), 1 - _share_below(chance[no], chance[yes])
    ranking = float(above.mean())
    moves = np.bincount(record[yes], (above - ranking) / len(above), record.max() + 1)
    moves += np.bincount(record[no], (below - ranking) / len(below), record.max() + 1)
    return _Order(ranking, len(above), left, moves)


def _share_below(values: np.ndarray, others: np.ndarray) -> np.ndarray:
    """For each value, the share of the others that are lower. One that is level counts for half."""
    others = np.sort(others)
    lower, not_higher = (np.searchsorted(others, values, side) for side in ("left", "right"))
    return (lower + not_higher) / (2 * len(others))


def _worse(group: int, order: _Order, others: Sequence[_Order]) -> tuple[_Look, float]:
    """Beside the other groups, each by itself, and how those do. In one list with all of them, a version
    would do well by only knowing which group leaves more often."""
    every = [order, *others]
    left = np.array([each.yes_records for each in every])
    doubts = np.array([each.doubt for each in every])
    share = np.array([other.yes for other in others]) / sum(other.yes for other in others)
    beside = float(share @ [other.ranking for other in others])
    gap, share = beside - order.ranking, np.array([-1.0, *share])
    # A few can look surer than they are by luck, so the doubt is never less than is usual for so many
    usual = np.maximum(doubts, (doubts * left**2).sum() / left.sum() / left)
    doubt = float(
        ((share @ np.array([each.moves for each in every])) ** 2).sum() + share**2 @ (usual - doubts)
    )
    # Most of the doubt can come from a small group on either side, so all count (Welch, Satterthwaite)
    parts = share**2 * usual
    records = float(parts.sum() ** 2 / (parts**2 / (left - 1)).sum()) + 1 if doubt else 2.0
    return _Look(group, "harder_to_tell", _luck(gap, math.sqrt(doubt), records), gap >= WORSE), beside


class _Chances:
    """What happened less what was said, once the chances are put right for everybody together: a shift, and
    whether high ones are too high. Only what is left after that can be about a group."""

    def __init__(self, chance: np.ndarray, y: np.ndarray, record: np.ndarray) -> None:
        self._chance, self._y, self._record = chance, y, record
        held = np.clip(chance, 1e-6, 1 - 1e-6)
        self._x = np.column_stack([np.ones(len(y)), np.log(held / (1 - held))])

        def loss(b: np.ndarray) -> float:
            s = self._x @ b
            return float((np.logaddexp(0, s) - y * s).sum())

        b = np.array([0.0, 1.0])
        now = loss(b)
        for _round in range(50):
            self._put(b)
            step = self._fitted(self._over)
            while (then := loss(b + step)) > now and np.abs(step).max() > 1e-9:
                step /= 2
            b, before, now = b + step, now, then
            if before - now < 1e-10 * abs(before):
                break
        self._put(b)
        # How much more luck there is in it than if each row were a record of its own. None, when it was
        # certain of everybody and right
        self._more_luck = (np.bincount(record, self._over) ** 2).sum() / (self._spread.sum() + 1e-9)

    def _put(self, b: np.ndarray) -> None:
        right = sigmoid(self._x @ b)
        self._over, self._spread = self._y - right, right * (1 - right)

    def _fitted(self, over: np.ndarray) -> np.ndarray:
        curve = (self._x * self._spread[:, None]).T @ self._x + np.eye(2) * 1e-9
        return np.linalg.solve(curve, self._x.T @ over)

    def off(self, group: int, here: np.ndarray, likely: float) -> _Look:
        # Putting everybody right took some of this group's own with it
        own = here - self._x @ self._fitted(self._spread * here)
        moves = np.bincount(self._record, self._over * own)
        # When few left by luck, those few say that luck is small, so what was to be expected counts too
        doubt = max((moves**2).sum(), self._more_luck * (self._spread * own**2).sum())
        more = float(self._over[here].sum())
        luck = 2 * _luck(abs(more), math.sqrt(doubt), likely)
        # By enough, both as it was said and beside everybody
        said, left = float(self._chance[here].sum()), float(self._y[here].sum())
        matters = all(math.copysign(1, more) * (left - each) >= OFF * each for each in (said, left - more))
        return _Look(group, "more_left" if more > 0 else "fewer_left", luck, matters)
