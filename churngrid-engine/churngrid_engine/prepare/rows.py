"""The rows of each table's newest copy beside the record they belong to, sorted by it and then by day.

Which rows are whose is only known once all of them are matched, because an ID can be written in several ways
and a name can be linked by hand. A run has matched them all, so it writes down what it found. One record can
then be shown, or scored again, without reading anybody else's rows."""

from collections.abc import Iterator, Sequence
from dataclasses import dataclass

import polars as pl
from churngrid_contract.models import Join

from churngrid_engine.facts import RECORD

from .matching import is_id
from .records import ROW, Asked, main_of, whose
from .steps import STEPS
from .tables import Kind, Table, called

# Beside the ones that facts are worked out from, there is room for other columns up to this many
COLUMNS = 12
# Values of one table in memory at once
VALUES = 60_000_000
_PLACE = "place"
_KINDS: dict[str, Kind] = {"number": "number", "date": "day", "yes_no": "yes"}


@dataclass(frozen=True)
class Own:
    """Columns are named by their place in `columns`. The main table has one row for each record. There,
    `told_0` says whether the rows of the first joined table can be told for it at all (FR-118). It is null
    for one that has no ID of its own in that table, where nothing needs telling."""

    table: str
    columns: Sequence[str]
    rows: pl.DataFrame


def rows_today(asked: Asked) -> Iterator[Own]:
    """The main table first, and then the joined ones in the order of the data map."""
    start = [("day", asked.map.start)] if asked.map.start else []
    links = [("text", join.main) for join in asked.joins.values()]
    raw = [
        frame.with_row_index(_PLACE) for frame in asked.main.frames([("text", asked.map.id), *start, *links])
    ]
    main = main_of(asked, raw)
    told, others = {}, []
    for join in asked.joins.values():
        # Newest copy only, as today's facts are
        links = asked.table(join.table).newest([("text", join.column)])
        record, known = whose(asked, join, main, raw, links, None)
        others.append((join, record))
        told[join.table] = pl.Series(known)
    # All of them, because people look at them too. Beyond what the map can hold there are none
    names = [c.name for c in asked.map.columns if asked.main.types.get(c.name, "empty") != "empty"]
    newest = main.newest.sort(RECORD)
    number = main.records.search_sorted(newest[RECORD])
    rows = _values(asked.main, names)[newest[_PLACE]]
    yield Own(
        asked.map.main,
        names,
        pl.concat([newest.select(RECORD), rows], how="horizontal").with_columns(
            pl.when(newest.select(own=_own(join))["own"])
            .then(told[join.table].gather(number))
            .alias(f"told_{i}")
            if join.by == "id"
            else pl.lit(True).alias(f"told_{i}")
            for i, join in enumerate(asked.joins.values())
        ),
    )
    for join, record in others:
        table = asked.table(join.table)
        place = pl.DataFrame({ROW: record}).with_row_index(_PLACE)
        # The newest first, so that whoever shows a few of many can stop there
        day = [table.newest([("day", join.date)]).to_series()] if join.date else []
        place = place.with_columns(d.alias("day") for d in day).filter(pl.col(ROW) >= 0)
        down = [False, *(True for _ in day)]
        place = place.sort(ROW, *("day" for _ in day), descending=down, nulls_last=True, maintain_order=True)
        names = _columns(asked, join, len(record))
        rows = _values(table, names)[place[_PLACE]]
        ids = main.records.gather(place[ROW]).alias(RECORD)
        yield Own(join.table, names, pl.concat([ids.to_frame(), rows], how="horizontal"))


def _own(join: Join) -> pl.Expr:
    return is_id(pl.col(called("text", join.main))).fill_null(False)


def _columns(asked: Asked, join: Join, rows: int) -> list[str]:
    table = asked.table(join.table)
    used = [join.column, *([join.date] if join.date else [])]
    for step, _ in asked.works:
        if getattr(step, "table", None) == join.table:
            used += [column for _, column in STEPS[step.kind].wants(step, asked)]
    used = list(dict.fromkeys(used))
    room = min(COLUMNS, VALUES // max(1, rows)) - len(used)
    more = [name for name, kind in table.types.items() if name not in used and kind != "empty"]
    return used + more[: max(0, room)]


def _values(table: Table, names: Sequence[str]) -> pl.DataFrame:
    """As the reader kept them, so that sending them again gives the same facts."""
    wants = [(_KINDS.get(table.types[name], "text"), name) for name in names]
    held = table.newest(wants)
    return held.select(
        (pl.col(called(kind, name)) == 1 if kind == "yes" else pl.col(called(kind, name))).alias(f"c{i}")
        for i, (kind, name) in enumerate(wants)
    )
