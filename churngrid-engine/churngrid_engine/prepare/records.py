"""The tables of one question, cleaned, matched and sorted, ready to say what was known on any day (FR-61)."""

from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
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

    def has(self, kind: str) -> bool:
        return any(step.kind == kind and is_on(step) for step in self.recipe.steps)

    @cached_property
    def joins(self) -> dict[str, Join]:
        """Tables that the recipe joins and that can be used. Without a date, only one row for each record can
        (FR-113)."""
        joined = {step.table for step in self.recipe.steps if step.kind == "join" and is_on(step)}
        return {j.table: j for j in self.map.joins if j.on and j.table in joined and (j.date or j.single)}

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

    def match(self, join: Join, main: pl.DataFrame, values: pl.Series, tidy: bool) -> Match:
        """By the newest copy of the main table. Which record an ID means has nothing to do with time."""
        record = main[called("text", self.map.id)].alias(RECORD)
        if join.by == "name":
            return match_names(record.drop_nulls(), values, self.names.get(join.table, ()))
        return match_ids(pl.DataFrame([record, main[called("text", join.main)].alias(VALUE)]), values, tidy)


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
class Joined:
    """Another table, with its rows sorted by record and day. Without dates, by copy and record."""

    keys: np.ndarray
    rows: pl.DataFrame
    # By number of the record: whether its rows can be told at all
    known: np.ndarray
    # The days of the copies. Only without dates
    taken: np.ndarray | None

    def numbers(self, kind: Kind, column: str) -> np.ndarray:
        """Unknown is NaN. Days are counted from 1970."""
        return as_numbers(self.rows[called(kind, column)])


@dataclass(frozen=True)
class Ready:
    asked: Asked
    facts: tuple[Fact, ...]
    main: Main
    joined: Mapping[str, Joined]


def as_numbers(series: pl.Series) -> np.ndarray:
    # numpy has no blanks, so they come out as NaN
    return (series.to_physical() if series.dtype == pl.Date else series).cast(pl.Float64).to_numpy()


@dataclass(frozen=True)
class Sent:
    """The rows were sent together with their record, so nothing has to be matched (FR-119)."""

    # Tables whose rows cannot be told
    unmatched: Collection[str] = ()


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
        table: _joined(asked, join, main, raw[-1], wants[table], sent)
        for table, join in asked.joins.items()
        # A table that nothing is worked out from need not be read
        if any(getattr(step, "table", None) == table for step, _ in works)
    }
    return Ready(asked, facts, main, joined)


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
    fixes = [step for step in asked.recipe.steps if step.kind == "spellings" and is_on(step)]
    made = []
    for i, frame in enumerate(frames):
        if repeated[i]:
            frame = one_for_each(frame, RECORD, blanks[i] if blanks else None)
        for fix in fixes:
            column = called("text", fix.column)
            if column in frame.columns:
                frame = frame.with_columns(spelt(frame[column], fix))
        made.append(frame.drop_nulls(RECORD))
    taken = np.repeat([day_number(day) for day in asked.main.taken], [frame.height for frame in made])
    rows = pl.concat(made)
    records = rows[RECORD].unique().sort()
    keys = windows.key(number_of(records, rows[RECORD]), taken)
    order = np.argsort(keys, kind="stable")
    keys = keys[order]
    first = np.searchsorted(keys, windows.first_of(np.arange(len(records))))
    return Main(records, keys, rows[order], first, made[-1])


def number_of(records: pl.Series, some: pl.Series) -> np.ndarray:
    """The place of each in the sorted list of all records, or -1."""
    if not len(records):
        return np.full(len(some), -1)
    place = records.search_sorted(some, "left").to_numpy().astype(np.int64)
    there = records.gather(np.minimum(place, len(records) - 1)) == some
    return np.where(there.fill_null(False).to_numpy(), place, -1)


def day_number(day: date) -> int:
    return (day - date(1970, 1, 1)).days


def _joined(
    asked: Asked, join: Join, main: Main, newest: pl.DataFrame, wants: Sequence[Want], sent: Sent | None
) -> Joined:
    table = asked.table(join.table)
    link: Want = ("text", join.column)
    records = main.records
    if join.date:
        dated: Want = ("day", join.date)
        rows = table.newest([link, dated, *wants])
        record, known = _whose(asked, join, main, newest, rows, sent)
        # A row without a date cannot be placed, so it is never counted
        rows = rows.with_columns(pl.Series(ROW, record)).filter(
            pl.col(ROW) >= 0, pl.col(called(*dated)).is_not_null()
        )
        # By everything else too, so that the order in which rows arrived changes nothing, not even the last
        # digit
        rows = rows.sort([ROW, called(*dated), *(called(*want) for want in dict.fromkeys(wants))])
        return Joined(windows.key(rows[ROW].to_numpy(), as_numbers(rows[called(*dated)])), rows, known, None)
    frames = table.frames([link, *wants])
    blanks = None
    found = []
    known = np.zeros(len(records), bool)
    for i, frame in enumerate(frames):
        record, known = _whose(asked, join, main, newest, frame, sent)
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
    asked: Asked, join: Join, main: Main, newest: pl.DataFrame, rows: pl.DataFrame, sent: Sent | None
) -> tuple[np.ndarray, np.ndarray]:
    """The number of the record of each row, or -1, and which records have rows that can be told."""
    if sent is not None:
        known = join.table not in sent.unmatched
        if join.by == "id" and not rows.height:
            known = known and newest[called("text", join.main)][0] is not None
        return np.zeros(rows.height, np.int64), np.array([known])
    values = rows[called("text", join.column)]
    match = asked.match(join, newest, values, asked.has("tidy_ids"))
    to = values.to_frame(VALUE).join(match.values, on=VALUE, how="left", maintain_order="left")[RECORD]
    known = np.zeros(len(main.records), bool)
    known[number_of(main.records, match.known)] = True
    return number_of(main.records, to), known
