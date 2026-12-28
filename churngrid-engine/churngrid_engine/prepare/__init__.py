"""The one function that works out facts (FR-60), for training, for everyone and for one record alike."""

from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import date
from typing import Protocol

import numpy as np
import polars as pl
from churngrid_contract.models import DataMap, Fact, OneRecord, Prepared, Recipe, Warning

from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD, Facts, History

from .at import At
from .months import month_of
from .records import Asked, Ready, Sent, day_number, day_of_number, gather, notes_of, number_of, reach
from .rows import Own, rows_today
from .sending import RecordRefusedError, sent
from .steps import CLEANING
from .tables import called

# How many reference dates there are, one in each month (FR-62)
DATES = 24
# How many days old a record has to be to take part
OLD_ENOUGH = 30


def prepare(ready: Ready, refs: pl.DataFrame, now: bool = False) -> Facts:
    """Facts for each pair of record and reference date, from only what was known before that date.

    Training passes many dates for each record, a run passes today for everyone, and one score passes one
    pair. `now` is for today: a copy that was made this morning is known already. A record that no copy holds
    has no row in the answer."""
    records = ready.main.records
    pairs = (
        refs.select(pl.col(RECORD).cast(pl.String), pl.col(AS_OF).cast(pl.Date)).unique().sort(RECORD, AS_OF)
    )
    number = number_of(records, pairs[RECORD])
    pairs = pairs.filter(pl.Series(number >= 0))
    at = At(ready, number[number >= 0], pairs[AS_OF].to_physical().cast(pl.Int64).to_numpy(), now)
    steps = {fact.key: step for step, fact in ready.asked.works}
    made = {fact.key: at.fact(fact, steps.get(fact.key)) for fact in ready.facts}
    numbers = [fact.key for fact in ready.facts if fact.kind != "category"]
    rows = pairs.with_columns(**made).with_columns(
        pl.when(pl.col(n).is_finite()).then(n).alias(n) for n in numbers
    )
    return Facts(ready.facts, rows)


def everyone(ready: Ready) -> pl.DataFrame:
    """Every record that is active today, each with today. Not those who have yet to start, or for whom the
    outcome has happened. A "no" says that it has not."""
    asked, newest = ready.asked, ready.main.newest
    outcome = asked.map.outcome
    today = pl.lit(asked.today)
    if outcome.kind == "date":
        when = pl.col(called("day", outcome.column))
        open_ = when.is_null() | (when > today)
    else:
        open_ = pl.col(called("yes", outcome.column)).ne_missing(1)
    if asked.map.start:
        start = pl.col(called("day", asked.map.start))
        open_ = open_ & (start.is_null() | (start <= today))
    return newest.filter(open_).select(RECORD, today.alias(AS_OF))


def history(ready: Ready, horizon: int) -> History:
    """Rows to learn from (FR-62): past reference dates, and whether the outcome came within the window after
    each."""
    asked, newest = ready.asked, ready.main.newest
    outcome, taken = asked.map.outcome, asked.main.taken[-1]
    dated = outcome.kind == "date" or outcome.at is not None
    refs = _recorded(asked, newest, taken) if outcome.kind == "yes_no" else _monthly(ready, horizon, taken)
    facts = prepare(ready, refs, now=not dated)
    rows = facts.rows.join(refs, on=[RECORD, AS_OF], how="left", maintain_order="left")
    return History(facts.facts, rows, horizon, taken, dated)


def reference_days(until: int) -> np.ndarray:
    """The last ones up to a day, as numbers. Mostly five days earlier in the month than the one before, and
    never past the 27th, which every month has. On the 1st of every month, whatever holds on that day only
    would be learned. Only the month decides, so a newer copy adds a date and does not move the others."""
    months = month_of(np.array([until])) + np.arange(-DATES, 1)
    days = months.astype("datetime64[M]").astype("datetime64[D]").astype(np.int64) + months * 22 % 27
    return days[days <= until][-DATES:]


def _recorded(asked: Asked, newest: pl.DataFrame, taken: date) -> pl.DataFrame:
    """One row for each record whose answer is known, on the day it was recorded. Without a day, as the newest
    copy has it. Not as of today, or the same copies would give other rows tomorrow."""
    outcome = asked.map.outcome
    known = newest.drop_nulls(called("yes", outcome.column))
    if outcome.at:
        known = known.with_columns(pl.col(called("day", outcome.at)).alias(AS_OF)).filter(
            pl.col(AS_OF) <= taken
        )
    else:
        known = known.with_columns(pl.lit(taken).alias(AS_OF))
    return known.select(RECORD, AS_OF, (pl.col(called("yes", outcome.column)) == 1).alias(OUTCOME))


def _monthly(ready: Ready, horizon: int, taken: date) -> pl.DataFrame:
    """A record takes part from 30 days after it began until its outcome happens. Without a start date it
    began with its first row in another table. Those before it would be a client who has nothing and never
    leaves."""
    asked, newest = ready.asked, ready.main.newest
    days = reference_days(day_number(taken) - horizon)
    dates = pl.DataFrame({AS_OF: pl.Series(days, dtype=pl.Int32).cast(pl.Date)})
    window = pl.duration(days=horizon)
    return (
        newest.select(
            RECORD,
            ready.starts().alias("start"),
            pl.col(called("day", asked.map.outcome.column)).alias(HAPPENED),
        )
        .join(dates, how="cross")
        .filter(
            pl.col("start").is_null() | (pl.col("start") <= pl.col(AS_OF) - pl.duration(days=OLD_ENOUGH)),
            pl.col(HAPPENED).is_null() | (pl.col(HAPPENED) > pl.col(AS_OF)),
        )
        .select(
            RECORD,
            AS_OF,
            (pl.col(HAPPENED) <= pl.col(AS_OF) + window).fill_null(False).alias(OUTCOME),
            HAPPENED,
        )
    )


def facts_today(asked: Prepared, report: Callable[[int], None]) -> Facts:
    """Every active record as of today, for scoring everyone."""
    ready = gather(Asked.of(asked))
    report(80)
    return prepare(ready, everyone(ready), now=True)


def records_today(asked: Prepared) -> pl.DataFrame:
    """Every record of the newest copy, those whose outcome is known included, once each. Not for a model."""
    given, outcome = asked.map, asked.map.outcome
    cleaned = [step for step in asked.recipe.steps if step.kind in CLEANING]
    # Nothing is worked out, so no other table is read
    ready = gather(replace(Asked.of(asked), recipe=Recipe(steps=cleaned)))

    def held(kind: str, column: str | None, empty: pl.DataType) -> pl.Expr:
        return pl.col(called(kind, column)) if column else pl.lit(None, empty)

    if outcome.kind == "date":
        happened = held("day", outcome.column, pl.Date())
        known = happened.is_not_null()
    else:
        happened = held("day", outcome.at, pl.Date())
        known = pl.col(called("yes", outcome.column)) == 1
        happened = pl.when(known).then(happened)
    return ready.main.newest.select(
        RECORD,
        held("text", given.name, pl.String()).alias("name"),
        held("text", given.owner, pl.String()).alias("owner"),
        held("number", given.money, pl.Float64()).alias("money"),
        held("number", given.term, pl.Float64()).alias("term"),
        happened.alias(HAPPENED),
        known.alias(OUTCOME),
    ).sort(RECORD)


class Shape(Protocol):
    """A table without its copies: what a model keeps of the tables it learned from."""

    table: str
    name: str
    columns: Sequence[object]


def facts_of_one(
    data_map: DataMap,
    recipe: Recipe,
    tables: Sequence[Shape],
    one: OneRecord,
    as_of: date,
    learned: Sequence[Fact],
) -> tuple[Facts, list[Warning]]:
    """One record that brings its own rows (FR-80, FR-119). `learned` is the facts of the model, which say
    since when each is known."""
    asked = Asked(as_of, data_map, recipe, {}, {}, one.companies or (), notes_of(one.jev))
    given, warnings = sent(data_map, asked.joins, tables, one, as_of)
    steps, known = {step.id: step for step in recipe.steps}, {fact.key: fact for fact in learned}
    first = {
        fact.table: day_number(fact.known_from) - back
        for fact in learned
        if fact.table and fact.known_from and fact.step in steps and (back := reach(steps[fact.step]))
    }
    first |= {rows.table: day_number(rows.first) for rows in one.related if rows.first}
    until = {rows.table: day_number(min(rows.until, as_of)) for rows in one.related if rows.until}
    ready = gather(
        replace(asked, tables=given), Sent([table.root for table in one.unmatched or ()], first, until)
    )
    made = prepare(
        ready, ready.main.records.to_frame(RECORD).with_columns(pl.lit(as_of).alias(AS_OF)), now=True
    )
    return Facts(tuple(known.get(fact.key, fact) for fact in made.facts), made.rows), warnings


def days_of(ready: Ready) -> dict[str, tuple[date, date]]:
    """The first day that each joined table with dates can speak for today, and the day it is read as of. What
    a record that is read out of the copies has to bring (`first` and `until`) to get the same answer as in a
    run."""
    spans = {table: joined.span.now for table, joined in ready.joined.items() if joined.span}
    return {table: (day_of_number(first), day_of_number(until)) for table, (first, until) in spans.items()}


__all__ = [
    "Asked",
    "Own",
    "Ready",
    "RecordRefusedError",
    "days_of",
    "everyone",
    "facts_of_one",
    "facts_today",
    "gather",
    "history",
    "prepare",
    "records_today",
    "rows_today",
]
