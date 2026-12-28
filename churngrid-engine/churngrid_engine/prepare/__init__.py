"""The one function that works out facts (FR-60), for training, for everyone and for one record alike."""

from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import date, timedelta
from typing import Protocol

import numpy as np
import polars as pl
from churngrid_contract.models import DataMap, OneRecord, Prepared, Recipe, Warning

from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD, Facts, History

from .at import At
from .months import add_months
from .records import Asked, Ready, Sent, day_number, gather, number_of
from .sending import RecordRefusedError, sent
from .steps import CLEANING, STEPS
from .tables import called

# How many reference dates there are, one on the first of each month (FR-62)
DATES = 24
# How many days old a record has to be to take part
OLD_ENOUGH = 30


def prepare(ready: Ready, refs: pl.DataFrame) -> Facts:
    """Facts for each pair of record and reference date, from only what was known before that date.

    Training passes many dates for each record, a run passes today for everyone, and one score passes one
    pair. A record that no copy holds has no row in the answer."""
    records = ready.main.records
    pairs = (
        refs.select(pl.col(RECORD).cast(pl.String), pl.col(AS_OF).cast(pl.Date)).unique().sort(RECORD, AS_OF)
    )
    number = number_of(records, pairs[RECORD])
    pairs = pairs.filter(pl.Series(number >= 0))
    at = At(ready, number[number >= 0], pairs[AS_OF].to_physical().cast(pl.Int64).to_numpy())
    steps = {fact.key: step for step, fact in ready.asked.works}
    made = {}
    for fact in ready.facts:
        if fact.key in steps:
            column = STEPS[steps[fact.key].kind].work(steps[fact.key], at)
        else:
            column = at.own(called(ready.asked.kind(ready.asked.map.main, fact.column), fact.column))
        made[fact.key] = column
    numbers = [fact.key for fact in ready.facts if fact.kind != "category"]
    rows = pairs.with_columns(**made).with_columns(
        pl.when(pl.col(n).is_finite()).then(n).alias(n) for n in numbers
    )
    return Facts(ready.facts, rows)


def everyone(ready: Ready) -> pl.DataFrame:
    """Every record that is active today, each with today. Not those who have yet to start, or whose outcome
    is known."""
    asked, newest = ready.asked, ready.main.newest
    outcome = asked.map.outcome
    today = pl.lit(asked.today)
    if outcome.kind == "date":
        when = pl.col(called("day", outcome.column))
        open_ = when.is_null() | (when > today)
    else:
        open_ = pl.col(called("yes", outcome.column)).is_null()
    if asked.map.start:
        start = pl.col(called("day", asked.map.start))
        open_ = open_ & (start.is_null() | (start <= today))
    return newest.filter(open_).select(RECORD, today.alias(AS_OF))


def history(ready: Ready, horizon: int) -> History:
    """Rows to learn from (FR-62): past reference dates, and whether the outcome came within the window after
    each."""
    asked, newest = ready.asked, ready.main.newest
    outcome, taken = asked.map.outcome, asked.main.taken[-1]
    # A table that was last copied some time ago says nothing about the time since. Its rows would seem to
    # have stopped
    until = min([taken, *(asked.table(table).taken[-1] for table, join in asked.joins.items() if join.date)])
    if outcome.kind == "yes_no":
        refs = _recorded(asked, newest, until)
    else:
        refs = _monthly(asked, newest, horizon, taken, until)
    facts = prepare(ready, refs)
    rows = facts.rows.join(refs, on=[RECORD, AS_OF], how="left", maintain_order="left")
    return History(facts.facts, rows, horizon, taken, outcome.kind == "date" or outcome.at is not None)


def _recorded(asked: Asked, newest: pl.DataFrame, until: date) -> pl.DataFrame:
    """One row for each record whose answer is known, on the day it was recorded. Without a day, as of
    today."""
    outcome = asked.map.outcome
    known = newest.drop_nulls(called("yes", outcome.column))
    if outcome.at:
        known = known.with_columns(pl.col(called("day", outcome.at)).alias(AS_OF)).filter(
            pl.col(AS_OF) <= until
        )
    else:
        known = known.with_columns(pl.lit(asked.today).alias(AS_OF))
    return known.select(RECORD, AS_OF, (pl.col(called("yes", outcome.column)) == 1).alias(OUTCOME))


def _monthly(asked: Asked, newest: pl.DataFrame, horizon: int, taken: date, until: date) -> pl.DataFrame:
    """A record takes part from 30 days after it began until its outcome happens."""
    last = min(taken - timedelta(days=horizon), until)
    first = add_months(np.array([day_number(last.replace(day=1))]), np.arange(1 - DATES, 1))
    dates = pl.DataFrame({AS_OF: pl.Series(first, dtype=pl.Int32).cast(pl.Date)})
    start = pl.col(called("day", asked.map.start)) if asked.map.start else pl.lit(None, pl.Date)
    window = pl.duration(days=horizon)
    return (
        newest.select(
            RECORD, start.alias("start"), pl.col(called("day", asked.map.outcome.column)).alias(HAPPENED)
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
    return prepare(ready, everyone(ready))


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
    data_map: DataMap, recipe: Recipe, tables: Sequence[Shape], one: OneRecord, as_of: date
) -> tuple[Facts, list[Warning]]:
    """One record that brings its own rows (FR-80, FR-119)."""
    given, warnings = sent(data_map, tables, one, as_of)
    ready = gather(
        Asked(as_of, data_map, recipe, given, {}), Sent([table.root for table in one.unmatched or ()])
    )
    return prepare(ready, pl.DataFrame({RECORD: [one.record_id], AS_OF: [as_of]})), warnings


__all__ = [
    "Asked",
    "Ready",
    "RecordRefusedError",
    "everyone",
    "facts_of_one",
    "facts_today",
    "gather",
    "history",
    "prepare",
    "records_today",
]
