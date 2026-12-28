"""Monthly revenue to expect from today's records (FR-143, FR-144)."""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any

import numpy as np
import polars as pl

from churngrid_engine.facts import RECORD

MONTHS = 6
# A range holds the truth 8 times in 10, and never trusts a version to miss by less than this
WIDE, LEAST_MISS = 1.28, 0.1
# Months of the test with fewer expected say more about luck than about the version
EXPECTED = 3
MOVERS, OWNERS = 100, 200
# What takes the place of WIDE when this many windows say how far out forecasts are (Student's t, 8 in 10)
FEW = {1: 3.078, 2: 1.886, 3: 1.638, 4: 1.533, 6: 1.44, 12: 1.356}


@dataclass(frozen=True)
class Month:
    """One month of the test: what was expected within the window, and what left."""

    as_of: date
    expected: float
    left: int


def gone_by(day: int, chances: Mapping[int, np.ndarray]) -> np.ndarray:
    """The chance of having left by this day. Between two windows, the risk of each day is the same."""
    before, passed = 0, 0.0
    for days in sorted(chances):
        risk = -np.log1p(-np.minimum(chances[days], 0.9999))
        if day <= days:
            return -np.expm1(-(passed + (risk - passed) * (day - before) / (days - before)))
        before, passed = days, risk
    raise ValueError("No window reaches this day")


def missed_by(months: Sequence[Month], days: int) -> tuple[float, float]:
    """How far past forecasts were out by more than luck, as a share of what was expected, and how far to go
    to each side for that."""
    used = [month for month in months if month.expected >= EXPECTED]
    if not used:
        return LEAST_MISS, WIDE * LEAST_MISS
    beyond = [((each.left - each.expected) ** 2 - each.expected) / each.expected**2 for each in used]
    miss = math.sqrt(max(0.0, float(np.mean(beyond))))
    # Six windows of 180 days that begin a month apart share most of who left, and say little more than one
    covered = (max(each.as_of for each in used) - min(each.as_of for each in used)).days / days + 1
    apart = min(len(used), covered)
    wide = np.interp(1 / apart, [0, *(1 / many for many in reversed(FEW))], [WIDE, *reversed(FEW.values())])
    return max(LEAST_MISS, miss), max(WIDE * LEAST_MISS, float(wide) * miss)


def forecast(
    scores: pl.DataFrame, windows: Sequence[int], tested: Mapping[int, Sequence[Month]]
) -> dict[str, Any]:
    """`tested` is how the version did in each window."""
    paying = scores.filter(pl.col("money") > 0)
    many = min(MONTHS, max(windows) // 30)
    money = paying["money"].to_numpy()
    chances = {days: paying[f"within_{days}"].to_numpy() for days in windows}
    total = float(money.sum())
    misses = {days: missed_by(tested.get(days, ()), days) for days in windows}
    out = [{"month": 0, "expected": total, "low": total, "high": total, "lost": 0.0, "leaving": 0.0}]
    for month in range(1, many + 1):
        chance = gone_by(30 * month, chances)
        lost = float((money * chance).sum())
        luck = float((money**2 * chance * (1 - chance)).sum())
        # A month alone is further out than half a year, in which good and bad months meet
        miss = misses[min(days for days in windows if days >= 30 * month)][1]
        wide = math.sqrt(WIDE**2 * luck + (miss * lost) ** 2)
        out.append(
            {
                "month": month,
                "expected": total - lost,
                "low": max(0.0, total - lost - wide),
                "high": min(total, total - lost + wide),
                "lost": lost,
                "leaving": float(chance.sum()),
            }
        )
    chance = gone_by(30 * many, chances)
    each = paying.select(RECORD, "owner", "money").with_columns(
        chance=pl.Series(chance), loss=pl.Series(money * chance)
    )
    owners = each.group_by("owner").agg(records=pl.len(), money=pl.sum("money"), loss=pl.sum("loss"))
    return {
        "total": total,
        "months": out,
        "miss": misses[max(windows)][0],
        "records": paying.height,
        "no_money": scores.height - paying.height,
        "movers": each.drop("owner").sort(["loss", RECORD], descending=[True, False]).head(MOVERS).to_dicts(),
        "owners": owners.sort(["loss", "owner"], descending=[True, False]).head(OWNERS).to_dicts()
        if each["owner"].null_count() < each.height
        else [],
    }
