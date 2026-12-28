"""How good a list is, on rows that nobody learned from (8.3). The order of the rows never matters."""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from churngrid_engine.facts import OUTCOME, RECORD

# Records with a "yes" in the test, without which nobody can say (FR-69)
ENOUGH_TO_JUDGE = 10
QUALITY = (("good", 0.80), ("useful", 0.68), ("weak", 0.58))


def ranking(scores: np.ndarray, y: np.ndarray) -> float:
    """The share of pairs, one "yes" and one "no", that are the right way round. A tie counts for half."""
    yes = int(y.sum())
    no = len(y) - yes
    if not yes or not no:
        return 0.5
    _, place, many = np.unique(scores, return_inverse=True, return_counts=True)
    rank = np.cumsum(many) - (many - 1) / 2
    return float((rank[place][y].sum() - yes * (yes + 1) / 2) / (yes * no))


@dataclass(frozen=True)
class Listed:
    """Everybody in one list, riskiest first. Those with the same score share what was found among them."""

    # After each group with one score: how many rows so far, how many "yes" among them, and the score
    rows: np.ndarray
    found: np.ndarray
    scores: np.ndarray

    def after(self, rows: float) -> float:
        return float(np.interp(rows, np.concatenate([[0], self.rows]), np.concatenate([[0], self.found])))

    def score_at(self, rows: int) -> float:
        """The lowest score among the first so many."""
        return float(self.scores[np.searchsorted(self.rows, rows)])

    def average_precision(self) -> float:
        yes = self.found[-1]
        return float((np.diff(self.found, prepend=0) * self.found / self.rows).sum() / yes) if yes else 0.0


def listed(scores: np.ndarray, y: np.ndarray) -> Listed:
    each, place = np.unique(-scores, return_inverse=True)
    rows = np.cumsum(np.bincount(place, minlength=len(each)))
    return Listed(rows, np.cumsum(np.bincount(place, weights=y, minlength=len(each))), -each)


def tenth(rows: int) -> int:
    return max(1, round(rows / 10))


def points_of(rows: int) -> list[int]:
    """Every place in a short list, and evenly spread ones after the first hundred."""
    close = range(1, min(rows, 100) + 1)
    return sorted({*close, *np.linspace(1, rows, 400).round().astype(int).tolist()})


def quality(rank: float, yes_records: int, no_records: int) -> str:
    if yes_records < ENOUGH_TO_JUDGE:
        return "too_few"
    # How far from a half luck alone gets, 99 times in 100. One record on many dates counts once
    luck = 2.58 * math.sqrt((yes_records + no_records + 1) / (12 * yes_records * max(1, no_records)))
    if rank <= 0.5 + luck:
        return "guessing"
    return next((word for word, least in QUALITY if rank >= least), "guessing")


def judged(method: str, chance: np.ndarray, rows: pl.DataFrame) -> dict[str, Any]:
    y = rows[OUTCOME].to_numpy()
    records, yes_records = rows[RECORD].n_unique(), rows.filter(pl.col(OUTCOME))[RECORD].n_unique()
    ranked, share, top, found = ranking(chance, y), float(y.mean()), tenth(len(y)), listed(chance, y)
    return {
        "method": method,
        "rows": len(y),
        "yes": int(y.sum()),
        "records": records,
        "yes_records": yes_records,
        "quality": quality(ranked, yes_records, records - yes_records),
        "ranking": ranked,
        "average_precision": min(1.0, found.average_precision()),
        "brier": float(((chance - y) ** 2).mean()),
        "brier_average": share * (1 - share),
        "tenth": {"rows": top, "found": round(found.after(top)), "by_chance": round(share * top)},
    }


def detail(chance: np.ndarray, y: np.ndarray) -> dict[str, Any]:
    """The curve, the risk lines and the eight groups of the method that was chosen."""
    found, low_first = listed(chance, y), np.argsort(chance, kind="stable")
    groups = [part for part in np.array_split(low_first, 8) if len(part)]
    lines = []
    for at in range(1, 100):
        over = chance >= at / 100
        lines.append({"at": at, "rows": int(over.sum()), "found": int(y[over].sum())})
    return {
        "curve": [
            {"rows": n, "found": found.after(n), "chance": found.score_at(n)} for n in points_of(len(y))
        ],
        "lines": lines,
        "groups": [
            {"rows": len(part), "said": float(chance[part].mean()), "happened": float(y[part].mean())}
            for part in groups
        ],
    }


def simple_rule(facts: Sequence[Fact], train: pl.DataFrame, test: pl.DataFrame) -> dict[str, Any] | None:
    """Sorting by one column: the best one on the rows to learn from, judged on the others (FR-74)."""

    def sorted_by(rows: pl.DataFrame, fact: Fact, sign: int) -> np.ndarray:
        # Unknown goes to the end of the list, because a person sorting a table would leave it there
        return sign * rows[fact.key].fill_null(-sign * math.inf).to_numpy()

    learned = train[OUTCOME].to_numpy()
    choices = [
        (ranking(sorted_by(train, fact, sign), learned), sign, fact)
        for fact in facts
        if fact.kind != "category"
        for sign in (1, -1)
    ]
    if not choices:
        return None
    _, sign, fact = max(choices, key=lambda choice: choice[0])
    y, scores = test[OUTCOME].to_numpy(), sorted_by(test, fact, sign)
    found = listed(scores, y)
    return {
        "fact": fact.key,
        "label": fact.label,
        "highest_first": sign > 0,
        "ranking": ranking(scores, y),
        "found": round(found.after(tenth(len(y)))),
        "curve": [{"rows": n, "found": found.after(n)} for n in points_of(len(y))],
    }
