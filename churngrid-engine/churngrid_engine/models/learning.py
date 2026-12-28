"""One method taught on some rows, with chances that mean what they say (FR-70 to FR-73)."""

import hashlib
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass

import numpy as np
import polars as pl
from churngrid_contract.base import Message
from churngrid_contract.models import Fact

from churngrid_engine.facts import OUTCOME, RECORD

from .encoding import Encoded, encode, encoding
from .methods import Fitted, Method, fit, sigmoid

PASSES = 3


class Calibration(Message):
    """The chance is `sigmoid(slope * raw + start)`. The slope is above zero, so the order never changes."""

    slope: float
    start: float

    def chance(self, raw: np.ndarray) -> np.ndarray:
        return sigmoid(self.slope * raw + self.start)


@dataclass(frozen=True)
class Learned:
    facts: tuple[Fact, ...]
    columns: tuple[Encoded, ...]
    fitted: Fitted
    calibration: Calibration

    def _numbers(self, rows: pl.DataFrame) -> np.ndarray:
        return encode(self.columns, self.facts, rows)

    def chances(self, rows: pl.DataFrame) -> np.ndarray:
        return self.calibration.chance(self.fitted.raw(self._numbers(rows)))

    def explain(self, rows: pl.DataFrame) -> "Explained":
        """The parts of one fact, such as each value of a category, are added together (FR-86)."""
        parts, start = self.fitted.pushes(self._numbers(rows))
        raw = np.zeros((rows.height, len(self.facts)))
        for at, column in enumerate(self.columns):
            raw[:, column.fact] += parts[:, at]
        average = float(self.calibration.chance(np.array([start]))[0])
        total = raw.sum(axis=1)
        chance = self.calibration.chance(start + total)
        # In proportion, so that they add up from the average to the chance (FR-87)
        scale = np.divide(chance - average, total, out=np.zeros_like(total), where=np.abs(total) > 1e-9)
        return Explained(chance, average, raw * scale[:, None] * 100, raw)


@dataclass(frozen=True)
class Explained:
    """`points` out of 100 for each row and fact. With `average`, those of one row add up to its chance."""

    chance: np.ndarray
    average: float
    points: np.ndarray
    raw: np.ndarray


def sides(rows: pl.DataFrame, many: int, salt: str) -> np.ndarray:
    """Which of `many` equal groups each row is in. A record is in one only. Each has its share of "yes"."""
    records = rows.group_by(RECORD).agg(pl.col(OUTCOME).any().alias("yes"))
    order = [hashlib.sha256(f"{salt}/{record}".encode()).digest() for record in records[RECORD]]
    dealt = (
        records.with_columns(pl.Series("order", order))
        .sort("yes", "order")
        .with_row_index("place")
        .select(RECORD, (pl.col("place") % many).alias("side"))
    )
    return rows.select(RECORD).join(dealt, on=RECORD, how="left", maintain_order="left")["side"].to_numpy()


def learn(
    method: Method, facts: Sequence[Fact], rows: pl.DataFrame, seed: int, step: Callable[[str], None]
) -> Learned:
    """Each pass teaches on two thirds of the records and asks about the others, which it has never seen."""
    y = rows[OUTCOME].to_numpy().astype(np.float64)
    side, asked = sides(rows, PASSES, f"pass/{seed}"), np.empty(len(y))
    for number in range(PASSES):
        step(f"pass {number + 1} of {PASSES}")
        here = side == number
        others = rows.filter(~here)
        columns = encoding(facts, others)
        taught = fit(method, encode(columns, facts, others), y[~here], seed + number)
        asked[here] = taught.raw(encode(columns, facts, rows.filter(here)))
    step("learning from all of these months")
    columns = encoding(facts, rows)
    fitted = fit(method, encode(columns, facts, rows), y, seed)
    return Learned(tuple(facts), tuple(columns), fitted, calibrate(asked, y))


def calibrate(raw: np.ndarray, y: np.ndarray) -> Calibration:
    """Platt scaling, by Newton's method on raw scores of an even size."""
    middle, spread = raw.mean(), raw.std() or 1.0
    u, share = (raw - middle) / spread, float(np.clip(y.mean(), 1e-4, 0.9999))
    a, b = 0.0, math.log(share / (1 - share))
    for _ in range(60):
        p = sigmoid(a * u + b)
        wrong, curve = p - y, p * (1 - p)
        aa, ab, bb = (curve * u * u).sum() + 1e-3, (curve * u).sum(), curve.sum() + 1e-9
        ga, gb, size = (wrong * u).sum(), wrong.sum(), aa * bb - ab * ab
        da, db = (bb * ga - ab * gb) / size, (aa * gb - ab * ga) / size
        a, b = a - float(np.clip(da, -2, 2)), b - float(np.clip(db, -2, 2))
        if abs(da) + abs(db) < 1e-9:
            break
    # What it learned may point the wrong way on new rows. Then every chance is close to the average
    if a < 0.01:
        a, b = 0.01, math.log(share / (1 - share))
    slope = a / spread
    return Calibration(slope=float(f"{slope:.9g}"), start=float(f"{b - slope * middle:.9g}"))
