"""Is the data good enough to learn from? (section 8.1, FR-64 to FR-68)"""

from collections.abc import Iterator
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from churngrid_engine.facts import AS_OF, OUTCOME, RECORD, History

from .at import At
from .records import Ready, day_number, number_of, reach
from .steps import Step
from .tables import called

FEWEST_RECORDS = 100
FEWEST_OUTCOMES = 30
# Below this, every result is marked "Low confidence"
GOOD_OUTCOMES = 100
# In how many of 100 pairs one fact may put the "yes" first by itself
ALONE, NEARLY_ALONE = 0.95, 0.85
MOSTLY, HARDLY, GAP, SMALL_GAP = 0.6, 0.05, 0.5, 0.25
# With fewer in either group a share says nothing
ENOUGH = 5
# A value that fewer records have is not looked at by itself
COMMON = 10
# Half a year. A record that had less time to get rows in a table says nothing about who lost theirs
A_WHILE = 180

type Line = dict[str, Any]
type Shares = tuple[float, float]


def check(ready: Ready, past: History) -> list[Line]:
    """Every line that is shown, each with its numbers."""
    ends = _Ends(ready, past)
    records = len(ends.yes)
    outcomes = past.rows.filter(OUTCOME)[RECORD].n_unique()
    others = int((~ends.yes).sum())
    share = float(past.rows[OUTCOME].mean() or 0)
    level = "stop" if outcomes < FEWEST_OUTCOMES else "warn" if outcomes < GOOD_OUTCOMES else "ok"
    needed = FEWEST_OUTCOMES if level == "stop" else GOOD_OUTCOMES
    lines = [
        _line("records", "ok" if records >= FEWEST_RECORDS else "stop", found=records, needed=FEWEST_RECORDS),
        _line("outcomes", level, found=outcomes, needed=needed),
        _line("dated", "ok" if past.dated else "warn"),
        _line("balance", "warn" if share > 0.5 else "ok", share=share),
    ]
    if others < FEWEST_OUTCOMES:
        lines.append(_line("others", "stop", found=others, needed=FEWEST_OUTCOMES))
    if undated := _without_a_day(ready):
        lines.append(_line("no_day", "warn", found=undated))
    if gone := len(ready.main.records) - ready.main.newest.height:
        lines.append(_line("gone", "warn", found=gone))
    for table, joined in ready.joined.items():
        if joined.span and joined.span.stopped:
            name, last = ready.asked.table(table).name, joined.span.last
            lines.append(_line("stopped", "warn", label=name, last=str(last), leave_out=_out("table", table)))
    return [*lines, *(list(_leaks(ends)) or [_line("no_leak", "ok")])]


def stops(checks: list[Line]) -> bool:
    return any(one["level"] == "stop" for one in checks)


def _line(code: str, level: str, **more: Any) -> Line:
    return {"code": code, "level": level, **more}


def _out(kind: str, key: str) -> dict[str, str]:
    return {"kind": kind, "id": key}


def _without_a_day(ready: Ready) -> int:
    """Records whose outcome is known, and which are left out because nobody recorded when (FR-62)."""
    outcome = ready.asked.map.outcome
    if outcome.kind != "yes_no" or outcome.at is None:
        return 0
    newest = ready.main.newest
    known = newest[called("yes", outcome.column)].is_not_null()
    return int((known & newest[called("day", outcome.at)].is_null()).sum())


class _Ends:
    """The last row to learn from of each record, and whether that record ended in "yes".

    The rows say how well a fact works. The records say how it was kept. A value that was changed when the
    outcome happened stands in for all the days before the first copy, and row by row that shows little,
    because most of those rows are a "no"."""

    def __init__(self, ready: Ready, past: History) -> None:
        self.ready = ready
        self.past = past
        self.rows = past.rows.unique(RECORD, keep="last", maintain_order=True)
        outcome = ready.asked.map.outcome
        newest = ready.main.newest
        if outcome.kind == "date":
            ended = (pl.col(called("day", outcome.column)) <= past.today).fill_null(False)
        else:
            ended = pl.col(called("yes", outcome.column)) == 1
        ended = self.rows.select(RECORD).join(
            newest.select(RECORD, yes=ended), on=RECORD, how="left", maintain_order="left"
        )
        self.yes = ended["yes"].fill_null(False).to_numpy()
        self.day = self.rows[AS_OF].to_physical().cast(pl.Int64).to_numpy()
        self.at = At(ready, number_of(ready.main.records, self.rows[RECORD]), self.day)

    def stood_in(self, fact: Fact, step: Step | None) -> np.ndarray | None:
        """Those with a "yes" for whom a later value may stand in for this fact, together with everybody
        else. None when there are too few of either."""
        # Before a table began, how many rows it had is unknown, and nothing stands in for that
        if fact.known_from is None or (step and reach(step)):
            return None
        return self.compared(~self.yes | self.before(day_number(fact.known_from)))

    def before(self, day: int) -> np.ndarray:
        # Without a day for the outcome, every value is from after it
        return (self.day <= day) if self.past.dated else np.ones(len(self.day), bool)

    def compared(self, some: np.ndarray) -> np.ndarray | None:
        return some if min((self.yes & some).sum(), (~self.yes & some).sum()) >= ENOUGH else None

    def plenty(self, some: np.ndarray) -> bool:
        """Whether a small difference between the two groups means anything."""
        return bool(min((self.yes & some).sum(), (~self.yes & some).sum()) >= FEWEST_OUTCOMES)

    def shares(self, there: np.ndarray, some: np.ndarray) -> Shares:
        return float(there[self.yes & some].mean()), float(there[~self.yes & some].mean())

    def most(self, some: np.ndarray) -> bool:
        """Whether enough of the "yes" is among them to spoil what is learned. As copies build up, fewer and
        fewer have a value from afterwards."""
        return bool((self.yes & some).sum() >= self.yes.sum() / 4)


def _leaks(ends: _Ends) -> Iterator[Line]:
    """What gives the answer away (FR-67): by being there for one group and not for the other, or by its
    values."""
    asked = ends.ready.asked
    steps = {fact.key: step for step, fact in asked.works}
    tables: set[str] = set()
    for table in ends.ready.joined:
        if found := _covers(ends, table):
            level, (yes, rest) = found
            if level == "stop":
                tables.add(table)
            name = asked.table(table).name
            yield _line("leak_covers", level, label=name, yes=yes, rest=rest, leave_out=_out("table", table))
    columns: set[str] = set()
    for fact in ends.past.facts:
        step = steps.get(fact.key)
        # A sum goes together with the column that it is worked out from
        if (
            getattr(step, "table", None) in tables
            or {getattr(step, "over", None), getattr(step, "under", None)} & columns
        ):
            continue
        kind, key = ("step", step.id) if step else ("column", fact.column)
        if line := _leak(ends, fact, step):
            if line["level"] == "stop":
                columns.add(key)
            yield {**line, "label": fact.label, "leave_out": _out(kind, key)}


def _leak(ends: _Ends, fact: Fact, step: Step | None) -> Line | None:
    some = ends.stood_in(fact, step)
    if some is not None and fact.column:
        yes, rest = ends.shares(ends.rows[fact.key].is_not_null().to_numpy(), some)
        few, many = sorted((yes, rest))
        if many - few > GAP if step else many > MOSTLY and few < HARDLY:
            return _line("leak_filled", "stop" if ends.most(some) else "warn", yes=yes, rest=rest)
    kind = step.kind if step else None
    # Many leave when a contract ends, and that is what there is to learn. Only the dates themselves can tell
    # too much
    rows = ends.past.rows
    if fact.known_from and step and reach(step):
        # That it is unknown says which year it is, and nothing about the record
        rows = rows.filter(pl.col(AS_OF) >= fact.known_from)
    found = 0.5 if kind == "renewal" else _alone(rows[fact.key], fact.kind, rows[RECORD], rows[OUTCOME])
    if found > ALONE:
        return _line("leak_alone", "stop", ranked=found)
    if some is None:
        return None
    records, yes = ends.rows[RECORD].filter(some), pl.Series(ends.yes).filter(some)
    kept = {
        "tenure": lambda: [ends.at.start],
        "renewal": lambda: [ends.at.start, ends.at.number(ends.ready.asked.map.term)],
    }
    values = [pl.Series(v).fill_nan(None) for v in kept[kind]()] if kind in kept else [ends.rows[fact.key]]
    found = max(_alone(v.filter(some), fact.kind, records, yes) for v in values)
    if found <= (NEARLY_ALONE if ends.plenty(some) else ALONE):
        return None
    return _line("leak_alone", "stop" if found > ALONE and ends.most(some) else "warn", ranked=found)


def _covers(ends: _Ends, table: str) -> tuple[str, Shares] | None:
    """Whether a table says something about one group far more often than about the other."""
    ready, joined = ends.ready, ends.ready.joined[table]
    everyone = np.ones(len(ends.yes), bool)
    if ready.asked.joins[table].by == "name":
        there, some = joined.known[ends.at.record], ends.compared(everyone)
    elif joined.span is None:
        there = ends.at.covered(table)
        first = day_number(ready.asked.table(table).taken[0])
        some = ends.compared(~ends.yes | ends.before(first))
    else:
        some = ends.compared(ends.day >= joined.span.first + A_WHILE)
        # Any row at all for those who left, and a recent one for the others, who had more time to get one.
        # More rows for those who left may be the very reason they did. Hardly any can only mean that their
        # rows were removed
        start, end = ends.at.before(table, A_WHILE)
        there = np.where(ends.yes, np.isin(ends.at.record, joined.records), end > start)
    if some is None:
        return None
    yes, rest = ends.shares(there, some)
    gap = rest - yes if joined.span and ready.asked.joins[table].by == "id" else abs(yes - rest)
    if gap <= (SMALL_GAP if ends.plenty(some) else GAP):
        return None
    return "stop" if gap > GAP and ends.most(some) else "warn", (yes, rest)


def _alone(values: pl.Series, kind: str, records: pl.Series, truth: pl.Series) -> float:
    """In what share of pairs this fact by itself puts the "yes" above the "no", whichever way round it works,
    and also when each of its values is looked at by itself, such as a fee of 1 among other fees."""
    yes = truth.to_numpy()
    found = _by_value(values, records, truth, yes)
    if kind == "category":
        return found
    way = ranked(values.fill_null(float("-inf")).to_numpy(), yes)
    return max(found, way, 1 - way)


def _by_value(values: pl.Series, records: pl.Series, truth: pl.Series, yes: np.ndarray) -> float:
    """Each value stands for how often it ended in "yes" for the other records that have it. With its own
    answer in it, a long list of rare values would seem to know everything."""
    rows = pl.DataFrame({"value": values.cast(pl.String).fill_null(""), "record": records, "yes": truth})
    common = pl.col("record").n_unique().over("value") >= COMMON
    rows = rows.with_columns(pl.when(common).then("value"))
    own, all_ = ["value", "record"], ["value"]
    others = pl.len().over(all_) - pl.len().over(own)
    share = (pl.col("yes").sum().over(all_) - pl.col("yes").sum().over(own)) / others
    shares = rows.select(pl.when(others > 0).then(share).fill_null(pl.col("yes").mean())).to_series()
    return ranked(shares.to_numpy(), yes)


def ranked(values: np.ndarray, truth: np.ndarray) -> float:
    """Of all pairs of one "yes" and one "no", the share where the "yes" has the higher value. Ties count
    half."""
    _, place = np.unique(values, return_inverse=True)
    yes, no = np.bincount(place, truth), np.bincount(place, ~truth)
    pairs = yes.sum() * no.sum()
    return float((yes * (np.cumsum(no) - no / 2)).sum() / pairs) if pairs else 0.5
