"""Scores with their reasons: everybody in a run, or one record at once. Both go through the same lines."""

import math
from collections.abc import Sequence
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact, MoveItem
from churngrid_service.errors import CannotDoError

from churngrid_engine.facts import PREPARE_VERSION, RECORD, Facts

from .bundles import Version
from .learning import Explained

# A number this many times the highest one it learned from gets a warning (FR-81)
FAR_ABOVE = 1.5


def fitting(version: Version, facts: Facts) -> pl.DataFrame:
    """The rows, once it is certain that they hold what this version learned from (FR-60)."""
    wanted = {fact.key: fact.kind for fact in version.manifest.facts}
    if version.manifest.prepare != PREPARE_VERSION:
        raise CannotDoError("This version works out its facts in an older way. Train a new version.")
    if {fact.key: fact.kind for fact in facts.facts} != wanted:
        raise CannotDoError("The data map and recipe are not the ones that this version learned with.")
    return facts.rows


def scored(version: Version, rows: pl.DataFrame) -> tuple[Explained, dict[int, np.ndarray]]:
    """The main score with its reasons, and the chance within each window."""
    main = version.main.explain(rows)
    asked = {
        days: learned.chances(rows)
        for days, learned in version.windows.items()
        if days != version.manifest.horizon
    }
    return main, in_order(version.manifest.horizon, main.chance, asked)


def in_order(horizon: int, main: np.ndarray, others: dict[int, np.ndarray]) -> dict[int, np.ndarray]:
    """A longer window never shows a lower chance than a shorter one. The main score never moves (FR-142)."""
    known = {horizon: main}
    for days in sorted((d for d in others if d < horizon), reverse=True):
        known[days] = np.minimum(others[days], known[min(known)])
    for days in sorted(d for d in others if d > horizon):
        known[days] = np.maximum(others[days], known[max(known)])
    return dict(sorted(known.items()))


def results(version: Version, facts: Facts, records: pl.DataFrame) -> tuple[pl.DataFrame, float]:
    """The table of a run, one row for each record, and where every score started from."""
    rows = fitting(version, facts)
    main, windows = scored(version, rows)
    table = rows.select(RECORD).join(
        records.select(
            RECORD,
            "name",
            "owner",
            "money",
            "term",
        ),
        on=RECORD,
        how="left",
        maintain_order="left",
    )
    keys = [fact.key for fact in version.manifest.facts]
    return table.with_columns(
        pl.Series("probability", main.chance),
        *(pl.Series(f"within_{days}", chance) for days, chance in windows.items()),
        *(rows[key].alias(f"value_{at}") for at, key in enumerate(keys)),
        *(pl.Series(f"points_{at}", main.points[:, at]) for at in range(len(keys))),
    ).sort(RECORD), main.starting_point


def one(version: Version, facts: Facts, move: Sequence[MoveItem]) -> dict[str, Any]:
    """The body of `ScoreResult`, for the only row there is."""
    rows = fitting(version, facts)
    each = version.manifest.facts
    if move:
        rows = _moved(rows, {fact.key: fact for fact in each}, move)
    main, windows = scored(version, rows)
    values = [rows[fact.key][0] for fact in each]
    points, raw = main.points[0], main.raw[0]
    return {
        "record_id": rows[RECORD][0],
        "probability": float(main.chance[0]),
        "starting_point": main.starting_point,
        **(
            {"chances": {str(days): float(chance[0]) for days, chance in windows.items()}}
            if len(windows) > 1
            else {}
        ),
        "reasons": [
            {
                "fact": each[at].key,
                "label": each[at].label,
                "value": values[at] if each[at].kind != "yes_no" or values[at] is None else values[at] == 1,
                "points": float(points[at]),
                "raw": float(raw[at]),
            }
            for at in np.argsort(-np.abs(points), kind="stable")
        ],
        "warnings": unusual(version, values),
    }


def _moved(rows: pl.DataFrame, facts: dict[str, Fact], move: Sequence[MoveItem]) -> pl.DataFrame:
    if len({each.fact for each in move}) < len(move):
        raise CannotDoError("The same fact was moved twice.")
    changed = []
    for each in move:
        value, fact = each.value, facts.get(each.fact)
        if fact is None:
            raise CannotDoError("This version does not know one of the facts that were moved.")
        fits = isinstance(value, str) if fact.kind == "category" else isinstance(value, int | float)
        if value is not None and not fits:
            raise CannotDoError(f"{fact.label} cannot be moved to this.")
        if fact.kind == "yes_no" and value not in (0, 1, None):
            raise CannotDoError(f"{fact.label} is either yes or no.")
        kind = pl.String if fact.kind == "category" else pl.Float64
        put = value if fact.kind == "category" or value is None else float(value)
        changed.append(pl.lit(put, dtype=kind).alias(fact.key))
    return rows.with_columns(changed)


def unusual(version: Version, values: Sequence[Any]) -> list[dict[str, str]]:
    """What it never saw while it learned (FR-81). `values` is one for each of its facts."""
    found = []
    for fact, known, value in zip(version.manifest.facts, version.manifest.known, values, strict=True):
        if value is None:
            continue
        if fact.kind == "category":
            if value not in known.values:
                said = f"“{value[:80]}” was never seen in training, or too rarely. It counts as “other”."
                found.append({"field": fact.key, "message": f"{fact.label}: {said}"})
        elif known.highest is None:
            said = "was hardly ever known in training, or always the same, so it changes nothing here."
            found.append({"field": fact.key, "message": f"{fact.label} {said}"})
        elif value > FAR_ABOVE * max(known.highest, 0):
            said = f"far above anything in training (nothing was above {_short(known.highest)})"
            found.append({"field": fact.key, "message": f"{fact.label} is {said}, so take care."})
    return found


def _short(value: float) -> str:
    return f"{value:,.0f}" if value >= 10 or math.isclose(value, round(value)) else f"{value:,.2g}"
