"""The tables of one question, cleaned, matched and sorted, ready to say what was known on any day (FR-61)."""

from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from functools import cached_property
from typing import Any

import numpy as np
import polars as pl
from churngrid_contract.models import CompanyAnswer, DataMap, Fact, JevAnswers, Join, Link, Prepared, Recipe
from churngrid_service.errors import CannotDoError

from churngrid_engine.facts import RECORD

from . import windows
from .matching import LONGEST_ID, VALUE, Match, is_id, match_ids, match_names
from .steps import STEPS, Step
from .steps.dedupe import one_for_each
from .steps.late import without_a_day
from .steps.spellings import spelt
from .tables import Kind, Table, Want, called, stored
from .windows import Days
from .wording import label

ROW = "row"


def notes_of(given: Sequence[JevAnswers] | None) -> dict[str, dict[str, int]]:
    return {step.step: step.answers for step in given or ()}


@dataclass(frozen=True)
class Asked:
    """What to prepare: the map, the recipe and the tables they are about."""

    today: date
    map: DataMap
    recipe: Recipe
    tables: Mapping[str, Table]
    names: Mapping[str, Sequence[Link]]
    companies: Sequence[CompanyAnswer] = ()
    # What Jev said about each note, by its hash, for each step that asks
    notes: Mapping[str, Mapping[str, int]] = field(default_factory=dict)

    @staticmethod
    def of(given: Prepared) -> Asked:
        return Asked(
            given.today,
            given.map,
            given.recipe,
            {table.table: stored(table) for table in given.tables},
            {names.table: names.links for names in given.names},
            given.companies or (),
            notes_of(given.jev),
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
        return self.tables[table].name if table in self.tables else "A table that has gone"

    def has(self, kind: str) -> bool:
        return any(step.kind == kind and step.on for step in self.recipe.steps)

    @cached_property
    def joins(self) -> dict[str, Join]:
        """Tables that the recipe joins and that can be used. Without a date, only one row for each record can
        (FR-113)."""
        joined = {step.table for step in self.recipe.steps if step.kind == "join" and step.on}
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
        """The steps that work something out, each with a fact of its own."""
        return [
            (step, fact)
            for step in self.recipe.steps
            if step.on
            for fact in STEPS[step.kind].facts(step, self)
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


# Later than any day, and the most that `windows` has room for
ALWAYS = (1 << 19) - 1
# A silence is a stop when it is longer than this many days, and more than twice the longest one before
QUIET = 30
# With fewer days there is no usual silence to compare with
_FEW = 10
# After a year without a row nobody can say what a table held in between. It begins again with the next one,
# so that one wrong date long ago does not make it look much older than it is
_BREAK = 365


@dataclass(frozen=True)
class Span:
    """Which days a table can speak for. Before its first row nobody can say "none" (FR-118). After its last
    copy, or once its rows stopped, everybody would seem to have gone quiet, so it is read as of that day.

    What it says about a day comes from the rows before that day alone, like everything else."""

    # The day of the newest copy
    taken: int
    # The days with rows, each once. For each of them, the first of its stretch and the longest silence that
    # is still nothing unusual
    days: np.ndarray
    starts: np.ndarray
    patience: np.ndarray

    @staticmethod
    def of(days: np.ndarray, taken: int) -> Span:
        days = np.unique(days).astype(np.int64)
        gaps = np.diff(days, prepend=days[:1])
        begins = gaps > _BREAK
        begins[:1] = True
        stretch = np.cumsum(begins)
        first = np.flatnonzero(begins)[stretch - 1]
        # The longest gap so far. A higher number for each stretch starts it again
        shift = stretch * (_BREAK + 1)
        usual = np.maximum.accumulate(np.where(begins, 0, gaps) + shift) - shift
        enough = np.arange(len(days)) - first + 1 >= _FEW
        return Span(taken, days, days[first], np.where(enough, np.maximum(QUIET, 2 * usual), ALWAYS))

    @staticmethod
    def told(first: int, until: int) -> Span:
        """For rows that were sent, which cannot show it themselves."""
        return Span(until, np.array([until - 1]), np.array([first]), np.array([ALWAYS]))

    def at(self, day: Days) -> tuple[Days, Days]:
        """The first day it can speak for and the day it is read as of. They are the same when it cannot say
        anything."""
        until = np.minimum(day, self.taken)
        if not len(self.days):
            return until, until
        last = np.searchsorted(self.days, until) - 1
        silence = until - self.days[last]
        stopped = (last >= 0) & (silence > self.patience[last])
        until = np.where(stopped, self.days[last] + 1, until)
        says = (last >= 0) & (stopped | (silence <= _BREAK))
        return np.where(says, self.starts[last], until), until

    @property
    def now(self) -> tuple[int, int]:
        first, until = self.at(np.array([self.taken]))
        return int(first[0]), int(until[0])

    @property
    def last(self) -> date | None:
        """The day of the last row, for a table that stopped."""
        until = self.now[1]
        return day_of_number(until - 1) if until < self.taken else None


@dataclass(frozen=True)
class Joined:
    """Another table, with its rows sorted by record and day. Without dates, by copy and record."""

    keys: np.ndarray
    rows: pl.DataFrame
    # By number of the record: whether its rows can be told even when there are none
    known: np.ndarray
    # The days of the copies. Only without dates
    taken: np.ndarray | None = None
    # Only with dates
    span: Span | None = None

    def numbers(self, kind: Kind, column: str) -> np.ndarray:
        """Unknown is NaN. Days are counted from 1970."""
        return as_numbers(self.rows[called(kind, column)])


@dataclass(frozen=True)
class Register:
    """What Companies House says, with one place for each number and a last one for all that is not known.
    Days are counted from 1970, and unknown is NaN."""

    numbers: Mapping[str, int]
    created: np.ndarray
    closed: np.ndarray
    # The days on which it can be told whether accounts were overdue
    first: np.ndarray
    last: np.ndarray
    # When they were: the first such time of every company, then the second, and so on
    late: Sequence[tuple[np.ndarray, np.ndarray]]

    @staticmethod
    def of(answers: Sequence[CompanyAnswer]) -> Register:
        def days(some: Iterable[Any], missing: float = np.nan) -> np.ndarray:
            return np.array([*(day_number(d) if d else missing for d in some), np.nan], np.float64)

        times = [answer.late for answer in answers]
        return Register(
            {answer.number: i for i, answer in enumerate(answers)},
            days(a.created for a in answers),
            days(a.closed for a in answers),
            days(a.from_ for a in answers),
            days((a.until for a in answers), np.inf),
            [
                (
                    days(t[i].from_ if i < len(t) else None for t in times),
                    days((t[i].until if i < len(t) else None for t in times), np.inf),
                )
                for i in range(max(map(len, times), default=0))
            ],
        )

    def places(self, numbers: pl.Series) -> np.ndarray:
        """Where each number is, or the last place."""
        found = numbers.replace_strict(self.numbers, default=len(self.numbers), return_dtype=pl.Int64)
        return found.to_numpy()


@dataclass(frozen=True)
class Ready:
    asked: Asked
    facts: tuple[Fact, ...]
    main: Main
    joined: Mapping[str, Joined]

    @cached_property
    def register(self) -> Register:
        return Register.of(self.asked.companies)

    def starts(self) -> pl.Series:
        """The day each record of the newest copy began. Without a start date that is the day of its first row
        in any table with dates."""
        keys = np.concatenate([np.empty(0, np.int64), *(j.keys for j in self.joined.values() if j.span)])
        first = np.full(len(self.main.records), ALWAYS)
        np.minimum.at(first, windows.record_of(keys), windows.day_of(keys))
        newest = self.main.newest
        first = first[number_of(self.main.records, newest[RECORD])]
        first = pl.Series(first, dtype=pl.Int32).set(pl.Series(first == ALWAYS), None).cast(pl.Date)
        start = self.asked.map.start
        return newest[called("day", start)].fill_null(first) if start else first


def as_numbers(series: pl.Series) -> np.ndarray:
    # numpy has no blanks, so they come out as NaN
    return (series.to_physical() if series.dtype == pl.Date else series).cast(pl.Float64).to_numpy()


@dataclass(frozen=True)
class Sent:
    """The rows were sent together with their record, so nothing has to be matched (FR-119). A record goes by
    its place among those that were sent."""

    # For each table the record of each of its rows, and the records whose rows cannot be told
    whose: Mapping[str, Sequence[int]] = field(default_factory=dict)
    unmatched: Mapping[str, Sequence[int]] = field(default_factory=dict)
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
    main = main_of(asked, raw)
    joined = {
        table: _joined(asked, join, main, raw, wants[table], sent)
        for table, join in asked.joins.items()
        # A table that nothing is worked out from need not be read
        if any(getattr(step, "table", None) == table for step, _ in works)
    }
    if sent is None:
        facts = tuple(_known(asked, fact, main, joined) for fact in facts)
    return Ready(asked, facts, main, joined)


def reach(step: Step) -> int | None:
    """How many days back a table has to go for this step to have an answer."""
    return {"count": 1, "trend": 2}[step.kind] * step.days if step.kind in ("count", "trend") else None


# Days. Two years of reference dates, the longest window ahead and the longest one back all lie within this
_LONG_AGO = 1300
# Of the values of the last 30 days, this much more is blank than of the older ones
_FILLED_LATER, _ENOUGH = 0.2, 20


def _known(asked: Asked, fact: Fact, main: Main, joined: Mapping[str, Joined]) -> Fact:
    """Since when a fact is certain. For one from a dated table that may be all along."""
    step = next((s for s, made in asked.works if made.key == fact.key), None)
    table = joined.get(getattr(step, "table", None) or "")
    if table is None or table.span is None:
        return fact.model_copy(update={"known_from": _first_filled(asked, fact, step, main, table)})
    assert step is not None  # noqa: S101
    known = None
    first, until = table.span.now
    if back := reach(step):
        known = first + back
    elif step.kind in ("mean", "jev"):
        kind = "text" if step.kind == "jev" else "number"
        blank = table.rows[called(kind, step.column)].is_null().to_numpy()
        recent = windows.day_of(table.keys) >= until - QUIET
        if min(recent.sum(), (~recent).sum()) >= _ENOUGH:
            # Such as the hours of a ticket or its last note, which are there once it is closed. The past has
            # them too early
            known = table.span.taken if blank[recent].mean() - blank[~recent].mean() > _FILLED_LATER else None
    elif step.kind == "late" and without_a_day(step, table.rows).any():
        # Such a row may have been open on any day before the newest copy, and it is left out of that day too.
        # So the past can show that something was paid later
        known = table.span.taken
    if known is None or known <= min(until, day_number(asked.main.taken[-1]) - _LONG_AGO):
        return fact
    return fact.model_copy(update={"known_from": day_of_number(known)})


def _first_filled(asked: Asked, fact: Fact, step: Step | None, main: Main, table: Joined | None) -> date:
    """The day of the first copy that has what the fact is worked out from. A column can come later than its
    table."""
    if table is not None and table.taken is not None:
        rows, day, oldest = table.rows, table.taken[table.keys // max(1, len(main.records))], table.taken[0]
    else:
        rows, day, oldest = main.rows, windows.day_of(main.keys), day_number(asked.main.taken[0])
    used = (
        STEPS[step.kind].wants(step, asked)
        if step
        else [(asked.kind(asked.map.main, fact.column), fact.column)]
    )
    first = [day[rows[called(*want)].is_not_null().to_numpy()] for want in used]
    # With nothing in it at all, that is known since the oldest copy
    return day_of_number(max(int(some.min()) if len(some) else int(oldest) for some in first))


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


def main_of(asked: Asked, raw: Sequence[pl.DataFrame]) -> Main:
    record = called("text", asked.map.id)
    frames = [frame.with_columns(pl.col(record).alias(RECORD)) for frame in raw]
    repeated = [frame[RECORD].drop_nulls().is_duplicated().any() for frame in frames]
    dedupe = asked.has("dedupe")
    # Only with repeats does it matter which row is the most complete, and that means reading every column
    blanks = asked.main.blanks() if dedupe and any(repeated) else None
    start = called("day", asked.map.start) if asked.map.start else None
    fixes = [step for step in asked.recipe.steps if step.kind == "spellings" and step.on]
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
        record, known = whose(asked, join, main, copies, rows, sent)
        taken = day_number(table.taken[-1])
        if sent:
            span = Span.told(sent.first.get(table.id, -ALWAYS), sent.until.get(table.id, taken))
        # A row without a date cannot be placed, so it is never counted. Up to the first day of 1970 is what
        # programs write when they have no day
        rows = rows.with_columns(pl.Series(ROW, record)).filter(pl.col(called(*dated)) > date(1970, 1, 1))
        if not sent:
            span = Span.of(as_numbers(rows[called(*dated)]), taken)
        rows = rows.filter(pl.col(ROW) >= 0)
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
        record, known = whose(asked, join, main, copies, frame, sent)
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


def whose(
    asked: Asked,
    join: Join,
    main: Main,
    copies: Sequence[pl.DataFrame],
    rows: pl.DataFrame,
    sent: Sent | None,
) -> tuple[np.ndarray, np.ndarray]:
    """The number of the record of each row, or -1, and which records have an ID that tells them."""
    if sent is not None:
        number = number_of(main.records, copies[-1][called("text", asked.map.id)])
        own = copies[-1].select(is_id(pl.col(called("text", join.main))).fill_null(False)).to_series()
        told = np.ones(len(number), bool)
        told[np.array(sent.unmatched.get(join.table, ()), np.int64)] = False
        known = np.zeros(len(main.records), bool)
        known[number] = told & own.to_numpy() & (join.by == "id")
        return np.where(told, number, -1)[np.array(sent.whose.get(join.table, ()), np.int64)], known
    values = rows[called("text", join.column)]
    match = asked.match(join, copies, values, asked.has("tidy_ids"))
    to = values.to_frame(VALUE).join(match.values, on=VALUE, how="left", maintain_order="left")[RECORD]
    known = np.zeros(len(main.records), bool)
    known[number_of(main.records, match.known)] = True
    return number_of(main.records, to), known
