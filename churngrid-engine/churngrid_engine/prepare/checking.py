"""Is the data good enough to learn from? (section 8.1, FR-64 to FR-68)"""

from collections.abc import Iterator
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from churngrid_engine.facts import AS_OF, OUTCOME, RECORD, History

from . import prepare, windows
from .records import Asked, Ready, number_of
from .tables import called

FEWEST_RECORDS = 100
FEWEST_OUTCOMES = 30
# Below this, every result is marked "Low confidence"
GOOD_OUTCOMES = 100
# In how many of 100 pairs one fact may put the "yes" first by itself
ALONE = 0.95
MOSTLY, HARDLY, GAP = 0.6, 0.05, 0.5
# With fewer in either group a share says nothing
ENOUGH = 5
# A value that fewer records have is not looked at by itself. By chance alone it would look like a sign
COMMON = 10


def check(ready: Ready, past: History) -> list[dict[str, Any]]:
    """Every line that is shown, each with its numbers."""
    records = past.rows[RECORD].n_unique()
    outcomes = past.rows.filter(OUTCOME)[RECORD].n_unique()
    share = float(past.rows[OUTCOME].mean() or 0)
    enough = "ok" if records >= FEWEST_RECORDS else "stop"
    level = "stop" if outcomes < FEWEST_OUTCOMES else "warn" if outcomes < GOOD_OUTCOMES else "ok"
    needed = FEWEST_OUTCOMES if level == "stop" else GOOD_OUTCOMES
    leaks = list(_leaks(ready, past))
    return [
        {"code": "records", "level": enough, "found": records, "needed": FEWEST_RECORDS},
        {"code": "outcomes", "level": level, "found": outcomes, "needed": needed},
        {"code": "dated", "level": "ok" if past.dated else "warn"},
        {"code": "balance", "level": "warn" if share > 0.5 else "ok", "share": share},
        *(leaks or [{"code": "no_leak", "level": "ok"}]),
    ]


def stops(checks: list[dict[str, Any]]) -> bool:
    return any(one["level"] == "stop" for one in checks)


def _leaks(ready: Ready, past: History) -> Iterator[dict[str, Any]]:
    """What gives the answer away (FR-67): by being there for one group and not for the other, or by its
    values."""
    asked = ready.asked
    steps = {fact.key: step for step, fact in asked.works}
    now = _now(ready, past)
    yes = now[OUTCOME].to_numpy()

    def shares(there: np.ndarray) -> tuple[float, float]:
        if min(yes.sum(), (~yes).sum()) < ENOUGH:
            return 0.0, 0.0
        return float(there[yes].mean()), float(there[~yes].mean())

    def stop(code: str, label: str, kind: str, key: str, **numbers: float) -> dict[str, Any]:
        leave_out = {"kind": kind, "id": key}
        return {"code": code, "level": "stop", "label": label, **numbers, "leave_out": leave_out}

    covers = {table: shares(there) for table, there in _covered(ready, now[RECORD]).items()}
    leaking = [table for table, found in covers.items() if _uneven(asked, table, *found)]
    for table in leaking:
        found = dict(zip(("yes", "rest"), covers[table], strict=True))
        yield stop("leak_covers", asked.table(table).name, "table", table, **found)
    columns: set[str] = set()
    for fact in past.facts:
        step = steps.get(fact.key)
        # A sum goes together with the column that it is worked out from
        if (
            getattr(step, "table", None) in leaking
            or {getattr(step, "over", None), getattr(step, "under", None)} & columns
        ):
            continue
        kind, key = ("step", step.id) if step else ("column", fact.column)
        if fact.column:
            one, rest = shares(now[fact.key].is_not_null().to_numpy())
            if abs(one - rest) > GAP if step else one > MOSTLY and rest < HARDLY:
                columns.add(key)
                yield stop("leak_filled", fact.label, kind, key, yes=one, rest=rest)
                continue
        found = _alone(fact, past.rows)
        if fact.known_from:
            # A value that was changed when the outcome happened stands in for the days before it too. Row by
            # row that shows little, because most of those rows are a "no"
            found = max(found, _alone(fact, now))
        if found > ALONE:
            columns.add(key)
            yield stop("leak_alone", fact.label, kind, key, ranked=found)


def _now(ready: Ready, past: History) -> pl.DataFrame:
    """The records that take part, with every fact as the newest copy has it, and whether it ended in
    "yes"."""
    outcome = ready.asked.map.outcome
    if outcome.kind == "date":
        yes = pl.col(called("day", outcome.column)).is_not_null()
    else:
        yes = pl.col(called("yes", outcome.column)) == 1
    refs = past.rows.select(RECORD, pl.lit(ready.asked.today).alias(AS_OF)).unique()
    ended = ready.main.newest.select(RECORD, yes.alias(OUTCOME))
    return prepare(ready, refs).rows.join(ended, on=RECORD, maintain_order="left")


def _covered(ready: Ready, records: pl.Series) -> dict[str, np.ndarray]:
    """For each joined table, which records it says anything about."""
    record = number_of(ready.main.records, records)
    out = {}
    for table, joined in ready.joined.items():
        if ready.asked.joins[table].by == "name":
            out[table] = joined.known[record]
        elif joined.taken is None:
            out[table] = np.isin(record, windows.record_of(joined.keys))
        else:
            # In the newest copy, which comes last
            last = (len(joined.taken) - 1) * len(ready.main.records)
            out[table] = np.isin(record, joined.keys - last)
    return out


def _uneven(asked: Asked, table: str, yes: float, rest: float) -> bool:
    join = asked.joins[table]
    if join.date is None or join.by == "name":
        return abs(yes - rest) > GAP
    # More rows for those who left may be the very reason they did. Hardly any can only mean that their rows
    # were removed. With a yes or no, nobody can say which of the two had their rows removed
    return asked.map.outcome.kind == "date" and rest - yes > GAP


def _alone(fact: Fact, rows: pl.DataFrame) -> float:
    """In what share of pairs this fact by itself puts the "yes" above the "no", whichever way round it
    works."""
    truth = rows[OUTCOME].to_numpy()
    if fact.kind == "category":
        # Each value stands for how often it ended in "yes". Rare values are taken together
        records = pl.col(RECORD).n_unique().over(fact.key)
        value = pl.when(records >= COMMON).then(pl.col(fact.key).fill_null("")).alias("value")
        shares = rows.select(value, OUTCOME).select(pl.col(OUTCOME).mean().over("value"))
        return ranked(shares.to_series().to_numpy(), truth)
    found = ranked(rows[fact.key].fill_null(float("-inf")).to_numpy(), truth)
    return max(found, 1 - found)


def ranked(values: np.ndarray, truth: np.ndarray) -> float:
    """Of all pairs of one "yes" and one "no", the share where the "yes" has the higher value. Ties count
    half."""
    _, place = np.unique(values, return_inverse=True)
    yes, no = np.bincount(place, truth), np.bincount(place, ~truth)
    pairs = yes.sum() * no.sum()
    return float((yes * (np.cumsum(no) - no / 2)).sum() / pairs) if pairs else 0.5
