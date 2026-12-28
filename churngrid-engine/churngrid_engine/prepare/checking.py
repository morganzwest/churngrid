"""Is the data good enough to learn from? (section 8.1, FR-64 to FR-68)"""

import math
from collections.abc import Iterator
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from churngrid_engine.facts import AS_OF, OUTCOME, RECORD, History

from . import everyone, windows
from .at import At
from .records import ALWAYS, Ready, number_of, reach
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
# A value says something by itself when a "no" is this many times rarer among those who have it, and when that
# is as unlikely by chance as one in a million
RARER, CHANCE = 10, 14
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
    if ready.asked.map.outcome.kind == "date" and (never := ready.starts().null_count()):
        lines.append(_line("no_start", "warn", found=never))
    if not everyone(ready).height:
        lines.append(_line("nobody", "warn"))
    for table, joined in ready.joined.items():
        if joined.span and (last := joined.span.last):
            name = ready.asked.table(table).name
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
        self.ended = newest.select(RECORD, yes=ended.fill_null(False))
        self.yes = self.of(self.rows)
        self.record = number_of(ready.main.records, self.rows[RECORD])
        self.day = _days(self.rows)
        starts = newest.select(RECORD, start=ready.starts())
        start = self.rows.select(RECORD).join(starts, on=RECORD, how="left", maintain_order="left")["start"]
        self.start = start.to_physical().cast(pl.Int64).fill_null(-ALWAYS).to_numpy()

    def of(self, rows: pl.DataFrame) -> np.ndarray:
        """Whether the record of each row ended in "yes"."""
        return rows.join(self.ended, on=RECORD, how="left", maintain_order="left")["yes"].to_numpy()

    def first_kept(self, table: str | None) -> tuple[At, np.ndarray]:
        """What to compare, and whom. Of those with a "yes" the ones for whom the first copy that holds them
        stands in for the days before it, as that copy has them. And all the others at the same time."""
        main = self.ready.main
        if self.past.dated:
            first = windows.day_of(main.keys[main.first[self.record]])
        else:
            # Without a day for the outcome, only the newest copy is learned from
            first = self.day
        if table and (taken := self.ready.joined[table].taken) is not None:
            first = np.maximum(first, taken[0])
        some = self.yes & (self.day <= first)
        day = np.where(self.yes, first, _same_time(first[some], first))
        return At(self.ready, self.record, day, now=True), some | (~self.yes & (day >= first))

    def compared(self, some: np.ndarray) -> bool:
        return min((self.yes & some).sum(), (~self.yes & some).sum()) >= ENOUGH

    def plenty(self, some: np.ndarray) -> bool:
        """Whether a small difference between the two groups means anything."""
        return bool(min((self.yes & some).sum(), (~self.yes & some).sum()) >= FEWEST_OUTCOMES)

    def shares(self, there: np.ndarray, some: np.ndarray) -> Shares:
        return float(there[self.yes & some].mean()), float(there[~self.yes & some].mean())

    def most(self, some: np.ndarray) -> bool:
        """Whether enough of the "yes" is among them to spoil what is learned. As copies build up, fewer and
        fewer have a value from afterwards."""
        return bool((self.yes & some).sum() >= self.yes.sum() / 4)


def _same_time(days: np.ndarray, since: np.ndarray) -> np.ndarray:
    """For each of the others one of these days, not before `since`, or -1 when there is none. A price that
    went up for everybody would look like a sign if those who stayed were judged by a later time."""
    days = np.sort(days)
    first = np.searchsorted(days, since)
    left = len(days) - first
    # Spread over all of them, and the same each time
    place = first + np.arange(len(since)) * 7919 % np.maximum(left, 1)
    return np.append(days, -1)[np.where(left > 0, place, len(days))]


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
    table = ends.ready.joined.get(getattr(step, "table", None) or "")
    if table is None or table.span is None:
        return _leak_kept(ends, fact, step)
    # Before a table began everything is unknown, which says what year it is and nothing about the record
    rows = ends.past.rows
    begins = table.span.now[0] + (reach(step) or getattr(step, "days", 0))
    rows = rows.filter(pl.col(AS_OF).to_physical() >= begins)
    found = _ranked(rows, fact)
    if found > ALONE:
        return _line("leak_alone", "stop", ranked=found)
    if step.kind not in ("mean", "late"):
        return None
    # The rows of those who left may still be there, with what they held taken out. Of each record the row in
    # the middle, because the last one is where an honest sign of leaving would be
    # With a yes or no that was recorded on some day there is only one row for each
    if ends.ready.asked.map.outcome.kind == "date":
        truth = pl.Series(ends.of(rows))
        middle = rows.filter(truth).filter(
            pl.int_range(pl.len()).over(RECORD) == pl.len().over(RECORD) // 2,
        )
        others = rows.filter(~truth).group_by(RECORD, maintain_order=True).agg(pl.col(AS_OF).min())
        day = _same_time(_days(middle), _days(others))
        others = others.with_columns(pl.Series(AS_OF, day, dtype=pl.Int32).cast(pl.Date))
        rows = pl.concat([middle, rows.join(others, on=[RECORD, AS_OF], how="semi")])
    yes = ends.of(rows)
    fewest = min(yes.sum(), (~yes).sum())
    if fewest < ENOUGH:
        return None
    found = _alone(rows[fact.key], fact.kind, rows[RECORD], pl.Series(yes))
    return _too_well(found, plenty=fewest >= FEWEST_OUTCOMES, most=True)


def _leak_kept(ends: _Ends, fact: Fact, step: Step | None) -> Line | None:
    """For what comes from a copy, and stands in for the days before it."""
    at, some = ends.first_kept(getattr(step, "table", None))
    kind = step.kind if step else None
    enough = ends.compared(some)
    many = "stop" if ends.most(some) else "warn"
    dates = kind in ("tenure", "renewal")
    if dates:
        # A firm without contracts has no length of one, and only the renewal needs it
        values = [at.start] if kind == "tenure" else [at.start, at.number(ends.ready.asked.map.term)]
    else:
        values = [at.fact(fact, step)]
    values = [pl.Series(value).fill_nan(None) if fact.kind != "category" else value for value in values]
    if enough and fact.column:
        yes, rest = ends.shares(values[0].is_not_null().to_numpy(), some)
        few, much = sorted((yes, rest))
        if much - few > GAP if step else much > MOSTLY and few < HARDLY:
            return _line("leak_filled", many, yes=yes, rest=rest)
    # Many leave when a contract ends, so after so many months, and that is what there is to learn. Only the
    # dates themselves can tell too much
    if not dates and (found := _ranked(ends.past.rows, fact)) > ALONE:
        return _line("leak_alone", "stop", ranked=found)
    if not enough:
        return None
    # A table that lacks a record speaks for itself, and a blank in a column says as much as a value
    held = values[0] if step else values[0].cast(pl.String).fill_null("")
    if fact.column and (shares := _only_yes(ends, held, some)):
        yes, rest = shares
        return _line("leak_value", many if yes > MOSTLY and rest < HARDLY else "warn", yes=yes, rest=rest)
    records, truth = ends.rows[RECORD].filter(some), pl.Series(ends.yes).filter(some)
    found = max(_alone(value.filter(some), fact.kind, records, truth) for value in values)
    return _too_well(found, ends.plenty(some), ends.most(some))


def _too_well(found: float, plenty: bool, most: bool) -> Line | None:
    if found <= (NEARLY_ALONE if plenty else ALONE):
        return None
    return _line("leak_alone", "stop" if found > ALONE and most else "warn", ranked=found)


def _only_yes(ends: _Ends, values: pl.Series, some: np.ndarray) -> Shares | None:
    """How many of each group have a value that hardly anybody has but those with a "yes", such as a fee that
    was set to 0 when they left."""
    values = values.cast(pl.String)
    rows = pl.DataFrame({"value": values, "yes": ends.yes}).filter(some)
    share = float(rows["yes"].mean() or 0)
    held = (
        rows.drop_nulls()
        .group_by("value")
        .agg(pl.col("yes").sum(), all=pl.len())
        .filter(
            pl.col("all") - pl.col("yes") <= pl.col("all") * (1 - share) / RARER,
            pl.col("all") * -math.log(share) >= CHANCE,
        )
    )
    if not held.height:
        return None
    value = held.sort("yes", "value")["value"][-1]
    return ends.shares((values == value).fill_null(False).to_numpy(), some)


def _covers(ends: _Ends, table: str) -> tuple[str, Shares] | None:
    """Whether a table says something about one group far more often than about the other."""
    joined = ends.ready.joined[table]
    if joined.span is None:
        at, some = ends.first_kept(table)
        there = at.covered(table)
    else:
        at = At(ends.ready, ends.record, ends.day)
        some = ends.day >= np.maximum(at.says(table)[0], ends.start) + A_WHILE
        # Any row at all for those who left, and a recent one for the others, who had more time to get one.
        # More rows for those who left may be the very reason they did. Hardly any can only mean that their
        # rows were removed
        start, end = at.before(table, A_WHILE)
        there = np.where(ends.yes, np.isin(ends.record, windows.record_of(joined.keys)), end > start)
    if not ends.compared(some):
        return None
    yes, rest = ends.shares(there, some)
    gap = rest - yes if joined.span else abs(yes - rest)
    if gap <= (SMALL_GAP if ends.plenty(some) else GAP):
        return None
    return "stop" if gap > GAP and ends.most(some) else "warn", (yes, rest)


def _days(rows: pl.DataFrame) -> np.ndarray:
    return rows[AS_OF].to_physical().cast(pl.Int64).to_numpy()


def _ranked(rows: pl.DataFrame, fact: Fact) -> float:
    return _alone(rows[fact.key], fact.kind, rows[RECORD], rows[OUTCOME])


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
