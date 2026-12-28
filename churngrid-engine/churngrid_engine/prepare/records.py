"""The tables of one question, cleaned, matched and sorted, ready to say what was known on any day (FR-61)."""

from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from functools import cached_property

import numpy as np
import polars as pl
from churngrid_contract.models import DataMap, Fact, Join, Link, Prepared, Recipe
from churngrid_service.errors import CannotDoError

from churngrid_engine.facts import RECORD

from . import windows
from .matching import VALUE, Match, match_ids, match_names
from .steps import STEPS, Step, is_on
from .steps.dedupe import one_for_each
from .steps.spellings import spelt
from .tables import Kind, Table, Want, called, stored
from .wording import label

ROW = "row"
# As in the contract
LONGEST_ID = 200


@dataclass(frozen=True)
class Asked:
    """What to prepare: the map, the recipe and the tables they are about."""

    today: date
    map: DataMap
    recipe: Recipe
    tables: Mapping[str, Table]
    names: Mapping[str, Sequence[Link]]

    @staticmethod
    def of(given: Prepared) -> "Asked":
        return Asked(
            given.today,
            given.map,
            given.recipe,
            {table.table: stored(table) for table in given.tables},
            {names.table: names.links for names in given.names},
        )

    @cached_property
    def allowed(self) -> set[str]:
        """Columns of the main table that a step may work with. Not the ones that were left out, and never the
        outcome."""
        outcome = {self.map.outcome.column, self.map.outcome.at}
        return {c.name for c in self.map.columns if c.use in ("use", "role")} - outcome

    @property
    def main(self) -> Table:
        return self.table(self.map.main)

    def table(self, key: str) -> Table:
        found = self.tables.get(key)
        if found is None:
            raise CannotDoError("The data map uses a table that is not there any more. Change the data map.")
        return found

    def name(self, table: str) -> str:
        """For words about a step, which may be about a table that is not used any more."""
        return self.tables[table].name if table in self.tables else "A table that is gone"

    def has(self, kind: str) -> bool:
        return any(step.kind == kind and is_on(step) for step in self.recipe.steps)

    @cached_property
    def joins(self) -> dict[str, Join]:
        """Tables that the recipe joins and that can be used. Without a date, only one row for each record can
        (FR-113)."""
        joined = {step.table for step in self.recipe.steps if step.kind == "join" and is_on(step)}
        if self.map.main in joined:
            raise CannotDoError("The main table cannot be joined to itself. Change the data map.")
        return {j.table: j for j in self.map.joins if j.on and j.table in joined and self.usable(j)}

    def usable(self, join: Join) -> bool:
        if join.date is None:
            return join.single
        # Without the day of the outcome, nobody can say which rows came before it. Rows from afterwards would
        # give the answer away
        return self.map.outcome.kind == "date" or self.map.outcome.at is not None

    def dated(self, table: str) -> bool:
        return table in self.joins and self.joins[table].date is not None

    def kind(self, table: str, column: str) -> Kind:
        """What a column is as a fact."""
        kinds: dict[str, Kind] = {"number": "number", "yes_no": "yes"}
        return kinds.get(self.table(table).types.get(column, ""), "text")

    @cached_property
    def works(self) -> list[tuple[Step, Fact]]:
        """The steps that work something out, each with its fact."""
        return [
            (step, fact)
            for step in self.recipe.steps
            if is_on(step) and (fact := STEPS[step.kind].fact(step, self))
        ]

    def match(self, join: Join, main: Sequence[pl.DataFrame], values: pl.Series, tidy: bool) -> Match:
        """By the newest copy of the main table. Which record an ID means has nothing to do with time."""
        own = pl.col(called("text", self.map.id)).alias(RECORD)
        if join.by == "name":
            records = main[-1].select(own).to_series().drop_nulls()
            return match_names(records, values, self.names.get(join.table, ()))
        copies = [copy.select(own, pl.col(called("text", join.main)).alias(VALUE)) for copy in main]
        return match_ids(copies, values, tidy)


@dataclass(frozen=True)
class Main:
    """The main table. A record may be in several copies, and in each as it was then."""

    # All records, sorted. Their place here is their number
    records: pl.Series
    # The number of the record and the day of the copy, sorted, and the row that belongs to each
    keys: np.ndarray
    rows: pl.DataFrame
    # Where each record begins
    first: np.ndarray
    # What the newest copy holds: one row for each of its records
    newest: pl.DataFrame


@dataclass(frozen=True)
class Span:
    """Which days a table can speak for. Before its first row nobody can say "none" (FR-118). After its last
    copy, or after its rows stopped, everybody would seem to have gone quiet."""

    first: int
    # The day of the newest copy
    taken: int
    until: int

    @property
    def stopped(self) -> bool:
        return self.until < self.taken

    @property
    def last(self) -> date:
        """The day of the last row, for a table that stopped."""
        return day_of_number(self.until - 1)


# A silence is a stop when it is longer than this many days, and more than twice the longest one before
QUIET = 30


def _span(days: np.ndarray, taken: int) -> Span:
    # Up to the first day of 1970 is what programs write when they have no day
    there = np.unique(days[(days > 0) & (days <= taken)]).astype(np.int64)
    if not len(there):
        return Span(taken, taken, taken)
    silence = taken - there[-1]
    # With only a few days there is no usual silence to compare with
    stopped = len(there) >= 10 and silence > max(QUIET, 2 * np.diff(there).max())
    return Span(int(there[0]), taken, int(there[-1]) + 1 if stopped else taken)


@dataclass(frozen=True)
class Joined:
    """Another table, with its rows sorted by record and day. Without dates, by copy and record."""

    keys: np.ndarray
    rows: pl.DataFrame
    # By number of the record: whether its rows can be told at all
    known: np.ndarray
    # The days of the copies. Only without dates
    taken: np.ndarray | None = None
    # Only with dates
    span: Span | None = None

    @property
    def records(self) -> np.ndarray:
        """The numbers of those that have a row. Only with dates."""
        return np.unique(windows.record_of(self.keys))

    def numbers(self, kind: Kind, column: str) -> np.ndarray:
        """Unknown is NaN. Days are counted from 1970."""
        return as_numbers(self.rows[called(kind, column)])


@dataclass(frozen=True)
class Ready:
    asked: Asked
    facts: tuple[Fact, ...]
    main: Main
    joined: Mapping[str, Joined]

    def first_rows(self) -> pl.DataFrame:
        """RECORD and the `first` day it has a row on, in any table with dates."""
        keys = np.concatenate([np.empty(0, np.int64), *(j.keys for j in self.joined.values() if j.span)])
        rows = {"number": windows.record_of(keys), "first": pl.Series(windows.day_of(keys), dtype=pl.Int32)}
        first = pl.DataFrame(rows).group_by("number").agg(pl.col("first").min().cast(pl.Date))
        return first.select(self.main.records.gather(first["number"]).alias(RECORD), "first")


def as_numbers(series: pl.Series) -> np.ndarray:
    # numpy has no blanks, so they come out as NaN
    return (series.to_physical() if series.dtype == pl.Date else series).cast(pl.Float64).to_numpy()


@dataclass(frozen=True)
class Sent:
    """The rows were sent together with their record, so nothing has to be matched (FR-119)."""

    # Tables whose rows cannot be told
    unmatched: Collection[str] = ()
    # What each table can speak for, where that is not always
    first: Mapping[str, int] = field(default_factory=dict)
    until: Mapping[str, int] = field(default_factory=dict)


def gather(asked: Asked, sent: Sent | None = None) -> Ready:
    """Reads what the facts need, and nothing else. Once for all reference dates."""
    works, facts = asked.works, facts_of(asked)
    wants: dict[str, list[Want]] = {
        asked.map.main: [("text", asked.map.id)],
        **{table: [] for table in asked.joins},
    }
    outcome = asked.map.outcome
    mine = wants[asked.map.main]
    mine += [(asked.kind(asked.map.main, f.column), f.column) for f in facts if f.step is None and f.column]
    mine += [("day" if outcome.kind == "date" else "yes", outcome.column)]
    mine += [("day", c) for c in (outcome.at, asked.map.start) if c]
    mine += [("number", c) for c in (asked.map.term, asked.map.money) if c]
    mine += [("text", c) for c in (asked.map.name, asked.map.owner) if c]
    mine += [("text", join.main) for join in asked.joins.values()]
    for step, _ in works:
        kind = STEPS[step.kind]
        wants[getattr(step, "table", asked.map.main)] += kind.wants(step, asked)
    raw = asked.main.frames(mine)
    main = _main(asked, raw)
    joined = {
        table: _joined(asked, join, main, raw, wants[table], sent)
        for table, join in asked.joins.items()
        # A table that nothing is worked out from need not be read
        if any(getattr(step, "table", None) == table for step, _ in works)
    }
    if sent is None:
        facts = tuple(_known(asked, fact, joined) for fact in facts)
    return Ready(asked, facts, main, joined)


def reach(step: Step) -> int | None:
    """How many days back a table has to go for this step to have an answer."""
    return {"count": 1, "trend": 2}[step.kind] * step.days if step.kind in ("count", "trend") else None


# Two years of reference dates, the longest window ahead and the longest one back all lie within this
_LONG_AGO = 1300
# Of the values of the last 30 days, this much more is blank than of the older ones
_FILLED_LATER, _ENOUGH = 0.2, 20


def _known(asked: Asked, fact: Fact, joined: Mapping[str, Joined]) -> Fact:
    """Since when a fact from a dated table is certain, if that is not all along."""
    step = next((s for s, made in asked.works if made.key == fact.key), None)
    table = joined.get(getattr(step, "table", None) or "")
    if step is None or table is None or table.span is None:
        return fact
    known = None
    if back := reach(step):
        known = table.span.first + back
    elif step.kind == "mean":
        blank = np.isnan(table.numbers("number", step.column))
        recent = windows.day_of(table.keys) >= table.span.until - QUIET
        if min(recent.sum(), (~recent).sum()) >= _ENOUGH:
            # Such as the hours of a ticket, which are there once it is closed. The past has them too early
            known = table.span.taken if blank[recent].mean() - blank[~recent].mean() > _FILLED_LATER else None
    if known is None or known < day_number(asked.today) - _LONG_AGO:
        return fact
    return fact.model_copy(update={"known_from": day_of_number(known)})


def facts_of(asked: Asked) -> tuple[Fact, ...]:
    """Every fact, columns of the main table first and then in the order of the recipe."""
    found = [*_column_facts(asked), *(fact for _, fact in asked.works)]
    labels: set[str] = set()
    keys: set[str] = set()
    out = []
    for fact in found:
        if fact.key in keys:
            raise CannotDoError(f"Two steps of the recipe work out “{fact.label}”. Switch one of them off.")
        keys.add(fact.key)
        if fact.label in labels:
            table = asked.table(fact.table or asked.map.main).name.lower()
            fact = fact.model_copy(update={"label": f"{fact.label} ({table})"[:200]})
        labels.add(fact.label)
        out.append(fact)
    return tuple(out)


def _column_facts(asked: Asked) -> Iterator[Fact]:
    """The columns of the main table that the model may look at. An older value than the first copy's is not
    known."""
    main = asked.main
    for column in asked.map.columns:
        name = column.name
        if column.use != "use":
            continue
        if name in (asked.map.outcome.column, asked.map.outcome.at):
            raise CannotDoError(
                "The outcome cannot be a fact as well. Change the use of that column in the data map."
            )
        # A day by itself says nothing, and a column that is empty even less
        if name not in main.types or main.types[name] in ("date", "empty"):
            continue
        yield Fact.model_validate(
            {
                "key": f"column:{name}",
                "label": label(name),
                "kind": {"number": "number", "yes": "yes_no", "text": "category"}[asked.kind(main.id, name)],
                "unit": "money" if name == asked.map.money else "none",
                "table": main.id,
                "column": name,
                "step": None,
                "known_from": main.taken[0],
            }
        )


def _main(asked: Asked, raw: Sequence[pl.DataFrame]) -> Main:
    record = called("text", asked.map.id)
    frames = [frame.with_columns(pl.col(record).alias(RECORD)) for frame in raw]
    repeated = [frame[RECORD].drop_nulls().is_duplicated().any() for frame in frames]
    dedupe = asked.has("dedupe")
    # Only with repeats does it matter which row is the most complete, and that means reading every column
    blanks = asked.main.blanks() if dedupe and any(repeated) else None
    start = called("day", asked.map.start) if asked.map.start else None
    fixes = [step for step in asked.recipe.steps if step.kind == "spellings" and is_on(step)]
    made = []
    for i, frame in enumerate(frames):
        if repeated[i]:
            frame = one_for_each(frame, RECORD, blanks[i] if blanks else None, start)
        for fix in fixes:
            column = called("text", fix.column)
            if column in frame.columns:
                frame = frame.with_columns(spelt(frame[column], fix))
        made.append(frame.drop_nulls(RECORD))
    taken = np.repeat([day_number(day) for day in asked.main.taken], [frame.height for frame in made])
    rows = pl.concat(made)
    records = rows[RECORD].unique().sort()
    refuse_long(asked, records)
    keys = windows.key(number_of(records, rows[RECORD]), taken)
    order = np.argsort(keys, kind="stable")
    keys = keys[order]
    first = np.searchsorted(keys, windows.first_of(np.arange(len(records))))
    return Main(records, keys, rows[order], first, made[-1])


def refuse_long(asked: Asked, ids: pl.Series) -> None:
    if (ids.str.len_chars().max() or 0) > LONGEST_ID:
        raise CannotDoError(f"An ID in {asked.main.name} is longer than {LONGEST_ID} characters.")


def number_of(records: pl.Series, some: pl.Series) -> np.ndarray:
    """The place of each in the sorted list of all records, or -1."""
    if not len(records):
        return np.full(len(some), -1)
    place = records.search_sorted(some, "left").to_numpy().astype(np.int64)
    there = records.gather(np.minimum(place, len(records) - 1)) == some
    return np.where(there.fill_null(False).to_numpy(), place, -1)


def day_number(day: date) -> int:
    return (day - date(1970, 1, 1)).days


def day_of_number(number: int) -> date:
    return date(1970, 1, 1) + timedelta(days=int(number))


def _joined(
    asked: Asked,
    join: Join,
    main: Main,
    copies: Sequence[pl.DataFrame],
    wants: Sequence[Want],
    sent: Sent | None,
) -> Joined:
    table = asked.table(join.table)
    link: Want = ("text", join.column)
    records = main.records
    if join.date:
        dated: Want = ("day", join.date)
        rows = table.newest([link, dated, *wants])
        record, known = _whose(asked, join, main, copies, rows, sent)
        taken = day_number(table.taken[-1])
        if sent:
            span = Span(sent.first.get(table.id, -(10**5)), taken, sent.until.get(table.id, taken))
        else:
            span = _span(as_numbers(rows[called(*dated)].drop_nulls()), taken)
        # A row without a date cannot be placed, so it is never counted
        rows = rows.with_columns(pl.Series(ROW, record)).filter(
            pl.col(ROW) >= 0, pl.col(called(*dated)).is_not_null()
        )
        # By everything else too, so that the order in which rows arrived changes nothing, not even the last
        # digit
        rows = rows.sort([ROW, called(*dated), *(called(*want) for want in dict.fromkeys(wants))])
        return Joined(
            windows.key(rows[ROW].to_numpy(), as_numbers(rows[called(*dated)])), rows, known, span=span
        )
    frames = table.frames([link, *wants])
    blanks = None
    found = []
    known = np.zeros(len(records), bool)
    for i, frame in enumerate(frames):
        record, known = _whose(asked, join, main, copies, frame, sent)
        frame = frame.with_columns(pl.Series(ROW, record))
        there = frame.filter(pl.col(ROW) >= 0)
        if there[ROW].is_duplicated().any():
            blanks = blanks or table.blanks()
            there = one_for_each(frame.filter(pl.col(ROW) >= 0), ROW, blanks[i].filter(frame[ROW] >= 0))
        found.append(there.with_columns(pl.lit(i, pl.Int64).alias("copy")))
    rows = pl.concat(found)
    keys = rows["copy"].to_numpy() * len(records) + rows[ROW].to_numpy()
    order = np.argsort(keys, kind="stable")
    return Joined(keys[order], rows[order], known, np.array([day_number(day) for day in table.taken]))


def _whose(
    asked: Asked,
    join: Join,
    main: Main,
    copies: Sequence[pl.DataFrame],
    rows: pl.DataFrame,
    sent: Sent | None,
) -> tuple[np.ndarray, np.ndarray]:
    """The number of the record of each row, or -1, and which records have rows that can be told."""
    if sent is not None:
        known = join.table not in sent.unmatched
        whose = np.full(rows.height, 0 if known else -1)
        if join.by == "id" and not rows.height:
            known = known and copies[-1][called("text", join.main)][0] is not None
        return whose, np.array([known])
    values = rows[called("text", join.column)]
    match = asked.match(join, copies, values, asked.has("tidy_ids"))
    to = values.to_frame(VALUE).join(match.values, on=VALUE, how="left", maintain_order="left")[RECORD]
    known = np.zeros(len(main.records), bool)
    known[number_of(main.records, match.known)] = True
    return number_of(main.records, to), known
