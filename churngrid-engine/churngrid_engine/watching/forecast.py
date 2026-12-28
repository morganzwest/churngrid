"""Monthly revenue to expect from today's records (FR-143, FR-144)."""

import math
from collections.abc import Mapping, Sequence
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


def gone_by(day: int, chances: Mapping[int, np.ndarray]) -> np.ndarray:
    """The chance of having left by this day. Between two windows, the risk of each day is the same."""
    before, passed = 0, 0.0
    for days in sorted(chances):
        risk = -np.log1p(-np.minimum(chances[days], 0.9999))
        if day <= days:
            return -np.expm1(-(passed + (risk - passed) * (day - before) / (days - before)))
        before, passed = days, risk
    raise ValueError("No window reaches this day")


def missed_by(months: Sequence[tuple[float, int]]) -> float:
    """How far past forecasts were out by more than luck, as a share of what was expected."""
    beyond = [((left - e) ** 2 - e) / e**2 for e, left in months if e >= EXPECTED]
    return max(LEAST_MISS, math.sqrt(max(0.0, float(np.mean(beyond))))) if beyond else LEAST_MISS


def forecast(
    scores: pl.DataFrame, windows: Sequence[int], months: Sequence[tuple[float, int]]
) -> dict[str, Any]:
    """`months` is what was expected and what left in each month of the test."""
    paying = scores.filter(pl.col("money") > 0)
    many = min(MONTHS, max(windows) // 30)
    money = paying["money"].to_numpy()
    chances = {days: paying[f"within_{days}"].to_numpy() for days in windows}
    total, miss = float(money.sum()), missed_by(months)
    out = [{"month": 0, "expected": total, "low": total, "high": total, "lost": 0.0, "leaving": 0.0}]
    for month in range(1, many + 1):
        chance = gone_by(30 * month, chances)
        lost = float((money * chance).sum())
        luck = float((money**2 * chance * (1 - chance)).sum())
        wide = WIDE * math.sqrt(luck + (miss * lost) ** 2)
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
        "miss": miss,
        "records": paying.height,
        "no_money": scores.height - paying.height,
        "movers": each.drop("owner").sort(["loss", RECORD], descending=[True, False]).head(MOVERS).to_dicts(),
        "owners": owners.sort(["loss", "owner"], descending=[True, False]).head(OWNERS).to_dicts()
        if each["owner"].null_count() < each.height
        else [],
    }
