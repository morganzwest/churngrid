"""The three methods. Each learns from numbers, and gives a raw score and how far each number pushed it."""

import json
import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np
import xgboost as xgb
from churngrid_contract.base import Message

type Method = Literal["boosted_trees", "random_forest", "logistic_regression"]
METHODS: dict[Method, str] = {
    "boosted_trees": "Gradient boosted trees",
    "random_forest": "Random forest",
    "logistic_regression": "Logistic regression",
}
# The last digit of a sum depends on how it was shared out, so a job that trains always gets this many
# (FR-77). The service sees to it
THREADS = 4
# What the service or the tests allow this process, by OMP_NUM_THREADS
ALL = 0
# With fewer rows than this, sharing the work out takes longer than the work
WORTH_SHARING = 50_000
# No leaf rests on fewer rows than this (T-19)
LEAF_ROWS = 12
MOST_TREES = 2000
DEEPEST = 12


@dataclass(frozen=True)
class Trees:
    booster: xgb.Booster

    def raw(self, x: np.ndarray) -> np.ndarray:
        # Straight from the numbers: for one record, making a matrix takes far longer than the answer (NFR-1)
        return self.booster.inplace_predict(x, predict_type="margin").astype(np.float64)

    def pushes(self, x: np.ndarray) -> tuple[np.ndarray, float]:
        """Exact Shapley values, path dependent (FR-86), and where they start from."""
        # The start is the same for every row, so with none of them a blank one tells it
        asked = x if len(x) else np.full((1, x.shape[1]), np.nan)
        parts = self.booster.predict(_matrix(asked), pred_contribs=True).astype(np.float64)
        return parts[: len(x), :-1], float(parts[0, -1])

    def plain(self) -> Any:
        return json.loads(self.booster.save_raw("json"))


class Weight(Message):
    """`push`: for each standard deviation above the mean. `unknown`: when there is no value (FR-54)."""

    mean: float
    deviation: float
    push: float
    unknown: float
    # What this number adds on average, which is where its reasons are counted from
    usual: float


class Weights(Message):
    start: float
    weights: list[Weight]


@dataclass(frozen=True)
class Linear:
    fitted: Weights

    def _adds(self, x: np.ndarray) -> np.ndarray:
        each = self.fitted.weights
        z, unknown = _standard(x, np.array([w.mean for w in each]), np.array([w.deviation for w in each]))
        return z * np.array([w.push for w in each]) + unknown * np.array([w.unknown for w in each])

    def raw(self, x: np.ndarray) -> np.ndarray:
        return self.fitted.start + self._adds(x).sum(axis=1)

    def pushes(self, x: np.ndarray) -> tuple[np.ndarray, float]:
        usual = np.array([w.usual for w in self.fitted.weights])
        return self._adds(x) - usual, self.fitted.start + float(usual.sum())

    def plain(self) -> Any:
        return self.fitted.model_dump()


type Fitted = Trees | Linear


def _matrix(x: np.ndarray) -> xgb.DMatrix:
    return xgb.DMatrix(x, nthread=1)


def _standard(x: np.ndarray, mean: np.ndarray, deviation: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    unknown = np.isnan(x)
    # Nothing counts for more than four deviations, so that one odd value cannot decide a score
    return np.where(unknown, 0.0, np.clip((x - mean) / deviation, -4, 4)), unknown


def yes_weight(y: np.ndarray) -> float:
    """How much more a "yes" counts than a "no" (FR-71)."""
    return min(12.0, math.sqrt((len(y) - y.sum()) / max(1, y.sum())))


def fit(method: Method, x: np.ndarray, y: np.ndarray, seed: int) -> Fitted:
    return FIT[method](x, y, seed)


def _trees(x: np.ndarray, y: np.ndarray, rounds: int, settings: dict[str, Any]) -> Trees:
    heavy = yes_weight(y)
    weights = np.where(y, heavy, 1.0)
    threads = THREADS if len(y) >= WORTH_SHARING else 1
    data = xgb.QuantileDMatrix(x, label=y, weight=weights, max_bin=64, nthread=threads)
    common = {
        "tree_method": "hist",
        "max_bin": 64,
        "base_score": float(np.average(y, weights=weights)),
        "nthread": threads,
        "verbosity": 0,
    }
    booster = xgb.train(common | settings, data, num_boost_round=rounds)
    # The answers are the same however they are shared out, so as many as this process may use
    booster.set_param({"nthread": ALL})
    return Trees(booster)


def _boosted(x: np.ndarray, y: np.ndarray, seed: int) -> Trees:
    return _trees(
        x,
        y,
        150,
        {
            "objective": "binary:logistic",
            "max_depth": 4,
            "learning_rate": 0.06,
            "reg_lambda": 4,
            "subsample": 0.7,
            "colsample_bytree": 0.6,
            # A row can add this much at most, so a leaf that has it has enough rows
            "min_child_weight": LEAF_ROWS * 0.25 * max(1.0, yes_weight(y)),
            "seed": seed,
        },
    )


def _forest(x: np.ndarray, y: np.ndarray, seed: int) -> Trees:
    columns = x.shape[1]
    return _trees(
        x,
        y,
        1,
        {
            "objective": "reg:squarederror",
            "num_parallel_tree": 100,
            "max_depth": 8,
            "learning_rate": 1,
            "reg_lambda": 1,
            "subsample": 0.63,
            "colsample_bynode": min(1.0, (math.sqrt(columns) + 1) / columns),
            "min_child_weight": LEAF_ROWS * max(1.0, yes_weight(y)),
            "seed": seed,
        },
    )


def _logistic(x: np.ndarray, y: np.ndarray, _: int) -> Linear:
    """Newton's method, with a light pull towards zero. There is nothing random in it."""
    known = ~np.isnan(x)
    filled = np.where(known, x, 0.0).astype(np.float64)
    many = np.maximum(1, known.sum(axis=0))
    mean = filled.sum(axis=0) / many
    deviation = np.sqrt((np.where(known, filled - mean, 0.0) ** 2).sum(axis=0) / many)
    deviation[deviation == 0] = 1.0
    z, unknown = _standard(x, mean, deviation)
    # Whether a value is unknown is a number of its own, where that is neither rare nor the rule
    told = np.flatnonzero((unknown.sum(axis=0) >= LEAF_ROWS) & (known.sum(axis=0) >= LEAF_ROWS))
    a = np.column_stack([np.ones(len(y)), z, unknown[:, told]])
    weights = np.where(y, yes_weight(y), 1.0)
    pull = np.full(a.shape[1], 0.004 * weights.sum())
    pull[0] = 0.0

    def loss(b: np.ndarray) -> float:
        s = a @ b
        return float((weights * (np.logaddexp(0, s) - y * s)).sum() + (pull * b * b).sum() / 2)

    share = np.average(y, weights=weights)
    b = np.zeros(a.shape[1])
    b[0] = math.log(share / (1 - share))
    now = loss(b)
    for _round in range(50):
        p = sigmoid(a @ b)
        slope = a.T @ (weights * (p - y)) + pull * b
        curve = (a * (weights * p * (1 - p))[:, None]).T @ a + np.diag(pull + 1e-9)
        step = np.linalg.solve(curve, slope)
        while (then := loss(b - step)) > now and np.abs(step).max() > 1e-9:
            step /= 2
        b, before, now = b - step, now, then
        if before - now < 1e-10 * abs(before):
            break
    # Beyond this many digits it is the machine that speaks and not the data
    b = np.array([float(f"{v:.9g}") for v in b])
    push, not_known = b[1 : 1 + x.shape[1]], np.zeros(x.shape[1])
    not_known[told] = b[1 + x.shape[1] :]
    usual = push * z.mean(axis=0) + not_known * unknown.mean(axis=0)
    columns = (mean, deviation, push, not_known, usual)
    return Linear(
        Weights(
            start=float(b[0]),
            weights=[
                Weight(**dict(zip(Weight.model_fields, map(float, each), strict=True)))
                for each in zip(*columns, strict=True)
            ],
        )
    )


FIT: dict[Method, Callable[[np.ndarray, np.ndarray, int], Fitted]] = {
    "boosted_trees": _boosted,
    "random_forest": _forest,
    "logistic_regression": _logistic,
}


def sigmoid(z: np.ndarray) -> np.ndarray:
    return 0.5 * (1 + np.tanh(z / 2))
