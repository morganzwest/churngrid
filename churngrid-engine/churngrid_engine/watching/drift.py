"""Whether today's facts still look like the ones a version learned from (FR-97)."""

import math
from collections.abc import Sequence
from statistics import NormalDist
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from churngrid_engine.models.shapes import Known, shares

SHIFTING, CHANGED = 0.1, 0.25
# A group that was empty would make any change endless
LEAST = 0.005
# How seldom an ordinary month may show a change, over all the facts together
BY_LUCK = 0.01


def drift(facts: Sequence[Fact], known: Sequence[Known], rows: pl.DataFrame) -> list[dict[str, Any]]:
    """The most changed first."""
    found = []
    for fact, like in zip(facts, known, strict=True):
        was, now = (np.maximum(share, LEAST) for share in (np.array(like.shares), shares(fact, like, rows)))
        change = float(((now - was) * np.log(now / was)).sum())
        # Few records never have quite the same shares, even when nothing changed. Nor did those learned from
        apart = (
            rows.height
            * like.records
            / max(1, rows.height + like.records)
            * float(((now - was) ** 2 / was).sum())
        )
        if change < SHIFTING or apart < _luck(len(was) - 1, BY_LUCK / len(facts)):
            state = "steady"
        else:
            state = "shifting" if change < CHANGED else "changed"
        found.append({"fact": fact.key, "label": fact.label, "change": change, "state": state})
    return sorted(found, key=lambda each: -each["change"])


def _luck(groups: int, chance: float) -> float:
    """What a chi-square with this many degrees of freedom passes this seldom (Wilson and Hilferty)."""
    part = 2 / (9 * groups)
    return groups * (1 - part + NormalDist().inv_cdf(1 - chance) * math.sqrt(part)) ** 3
