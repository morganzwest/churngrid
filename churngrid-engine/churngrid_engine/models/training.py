"""One version: chosen, tested, compared and taught again on everything (section 8)."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol

import numpy as np
import polars as pl
from churngrid_contract.models import Fact
from churngrid_service.errors import CannotDoError

from churngrid_engine import VERSION
from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, PREPARE_VERSION, RECORD, History

from .bundles import WINDOWS, Manifest, Part, libraries
from .encoding import encoding
from .grouping import by_group
from .judging import ENOUGH_TO_JUDGE, detail, judged, ranking, simple_rule
from .learning import Learned, learn
from .methods import METHODS, Method
from .shapes import known
from .splitting import Split, split

# Records with a "yes", to learn a window from (FR-141), and to be sure of a version (FR-65)
ENOUGH_TO_LEARN = 30
ENOUGH_TO_BE_SURE = 100
# The same for the test alone
ENOUGH_TESTED = 25
# Rows of the test that the average pushes are taken from
SAMPLE = 2000


class Say(Protocol):
    def __call__(self, percent: int, doing: str | None = None) -> None: ...


@dataclass(frozen=True)
class Trained:
    manifest: Manifest
    windows: dict[int, Learned]
    # The rest of `TrainResult`, which is what people are shown
    shown: dict[str, Any]


class _Steps:
    """Counts what one method on one set of rows takes: three passes and one more."""

    def __init__(self, many: int, say: Say) -> None:
        self._many, self._done, self._say = many * 4, 0, say

    def of(self, name: str):
        def step(doing: str) -> None:
            self._say(min(98, 100 * self._done // self._many), f"{name}: {doing}")
            self._done += 1

        return step


def train(history: History, methods: Sequence[Method], seed: int, dataset: str, say: Say) -> Trained:
    rows, facts, horizon = history.rows, history.facts, history.horizon
    parts = split(rows, horizon, history.dated)
    _enough(facts, parts)
    others = [days for days in WINDOWS if days != horizon] if HAPPENED in rows.columns else []
    steps = _Steps(len(methods) + 1 + 2 * len(others), say)

    y = parts.test[OUTCOME].to_numpy()
    results: dict[Method, tuple[dict[str, Any], np.ndarray]] = {}
    for method in methods:
        taught = learn(method, facts, parts.train, seed, steps.of(METHODS[method]))
        chance = taught.chances(parts.test)
        results[method] = (judged(method, chance, parts.test), chance)
    # The one that ranks best (FR-70). On a tie, the one named first
    order = sorted(methods, key=lambda method: -results[method][0]["average_precision"])
    best = order[0]
    result, chance = results[best]

    # What is published comes from the test above. What is used has seen every month (FR-73)
    windows = {horizon: learn(best, facts, rows, seed, steps.of("Every month"))}
    told = {horizon: _told(horizon, chance, parts)} if HAPPENED in rows.columns else {}
    for days in others:
        learned, told[days] = _window(history, best, days, seed, steps.of(f"Within {days} days"))
        if learned:
            windows[days] = learned
    say(99, "Checking the result")

    sample = parts.test.gather_every(max(1, parts.test.height // SAMPLE))
    push = np.abs(windows[horizon].explain(sample).points).mean(axis=0)
    seen = known(facts, rows)
    rule = simple_rule(facts, parts.train, parts.test, chance)
    if rule and result["quality"] in ("too_few", "guessing"):
        rule["as_good"] = True
    # What is no use to anybody is no worse for some of them
    of_use = result["quality"] not in ("too_few", "guessing")
    yes_records = rows.filter(pl.col(OUTCOME))[RECORD].n_unique()
    windows = dict(sorted(windows.items()))
    manifest = Manifest(
        format="churngrid-model/1",
        engine=VERSION,
        prepare=PREPARE_VERSION,
        libraries=libraries(),
        dataset=dataset,
        method=best,
        seed=seed,
        horizon=horizon,
        facts=list(facts),
        known=seen,
        parts={
            str(days): Part(columns=list(part.columns), calibration=part.calibration)
            for days, part in windows.items()
        },
    )
    shown = {
        "method": best,
        "seed": seed,
        "engine": VERSION,
        "libraries": manifest.libraries,
        "rows": rows.height,
        "records": rows[RECORD].n_unique(),
        "yes_records": yes_records,
        "low_confidence": yes_records < ENOUGH_TO_BE_SURE or result["yes_records"] < ENOUGH_TESTED,
        "split": {
            "kind": "time" if parts.months else "random",
            "from": parts.months and parts.months[0],
            "to": parts.months and parts.months[1],
            "few_dates": parts.few_dates,
            "train": parts.train.height,
            "gap": parts.gap,
            "test": parts.test.height,
        },
        "methods": [results[method][0] for method in order],
        **detail(chance, y),
        "rule": rule,
        "drives": [
            {"fact": facts[at].key, "label": facts[at].label, "points": float(push[at])}
            for at in np.argsort(-push, kind="stable")
        ],
        "windows": [told[days] for days in sorted(told)],
        "by_group": by_group(facts, parts.train, parts.test, chance) if of_use else [],
        "facts": [
            {"fact": fact.model_dump(), "low": k.low, "high": k.high, "values": k.values}
            for fact, k in zip(facts, seen, strict=True)
        ],
    }
    return Trained(manifest, windows, shown)


def _enough(facts: Sequence[Fact], parts: Split) -> None:
    """The checks before training are stricter (8.1). This is what no sum can do without."""
    if parts.train.is_empty():
        raise CannotDoError(
            "The history is too short for a question about this many days. "
            "Add older records, or ask about fewer days."
        )
    # With too few to be tested on, the version says so itself (FR-69)
    if _fewest(parts.train) < ENOUGH_TO_JUDGE:
        raise CannotDoError(
            "There are too few known outcomes to learn from. "
            "Add older records, or a source that goes further back."
        )
    if not encoding(facts, parts.train):
        raise CannotDoError("No fact is known for enough records, or all of them have the same value.")


def _fewest(rows: pl.DataFrame) -> int:
    """How many different records left, or how many stayed, whichever is fewer."""
    return min(rows.filter(side)[RECORD].n_unique() for side in (pl.col(OUTCOME), ~pl.col(OUTCOME)))


def _can_learn(facts: Sequence[Fact], parts: Split) -> bool:
    """Whether a window has enough of its own (FR-141)."""
    enough = _fewest(parts.train) >= ENOUGH_TO_LEARN and _fewest(parts.test) >= ENOUGH_TO_JUDGE
    return enough and parts.months is not None and bool(encoding(facts, parts.train))


def _told(days: int, chance: np.ndarray, parts: Split) -> dict[str, Any]:
    """How many were expected and how many left, for each month of the test."""
    dates, y = parts.test[AS_OF], parts.test[OUTCOME].to_numpy()
    months = []
    for day in dates.unique().sort() if parts.months else []:
        here = (dates == day).to_numpy()
        months.append(
            {
                "as_of": day,
                "rows": int(here.sum()),
                "expected": float(chance[here].sum()),
                "left": int(y[here].sum()),
            }
        )
    return {
        "days": days,
        "learned": True,
        "rows": len(y),
        "expected": float(chance.sum()),
        "left": int(y.sum()),
        "records": parts.test[RECORD].n_unique(),
        "left_records": parts.test.filter(OUTCOME)[RECORD].n_unique(),
        "ranking": ranking(chance, y),
        "dates": months,
    }


def _window(
    history: History, method: Method, days: int, seed: int, step
) -> tuple[Learned | None, dict[str, Any]]:
    """The same method asked about another number of days, on months of its own (FR-141)."""
    ends = pl.col(AS_OF).dt.offset_by(f"{days}d")
    rows = history.rows.filter(ends <= history.today).with_columns(
        (pl.col(HAPPENED) <= ends).fill_null(False).alias(OUTCOME)
    )
    nothing = {
        "days": days,
        "learned": False,
        "rows": 0,
        "expected": 0.0,
        "left": 0,
        "records": 0,
        "left_records": 0,
        "ranking": None,
        "dates": [],
    }
    if rows.is_empty():
        return None, nothing
    parts = split(rows, days, history.dated)
    if not _can_learn(history.facts, parts):
        return None, nothing
    seed += days
    tried = learn(method, history.facts, parts.train, seed, lambda doing: step(f"{doing}, for a test"))
    return learn(method, history.facts, rows, seed, step), _told(days, tried.chances(parts.test), parts)
