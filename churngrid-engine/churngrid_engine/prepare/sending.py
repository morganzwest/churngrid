"""Records that were sent, checked against the data map (FR-81) and laid out like a copy of the tables."""

import re
from collections.abc import Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any

import polars as pl
from churngrid_contract.models import DataMap, Join, OneRecord, Warning
from churngrid_service.errors import CannotDoError

from .matching import is_id
from .tables import FIRST_DAY, LAST_DAY, Table, frame_of, held
from .wording import label

# Nobody reads more than this many at once
MOST = 50

type Problem = tuple[str, str]
type Shapes = Mapping[str, tuple[str, Mapping[str, str]]]
type Rows = Mapping[str, Sequence[Mapping[str, Any]]]


class RecordRefusedError(CannotDoError):
    def __init__(self, errors: Sequence[tuple[str, str]]) -> None:
        super().__init__("The record has problems.")
        self.errors = errors


@dataclass(frozen=True)
class Taken:
    """What can be scored of some records that were sent. A record goes by its place among all of them."""

    # Laid out like a copy. The main table has one row for each that is right, in the order of `right`
    tables: dict[str, Table]
    right: list[int]
    # For each joined table the place in `right` that each of its rows belongs to, and those it cannot tell
    whose: dict[str, list[int]]
    unmatched: dict[str, list[int]]
    # One list for each in `right`
    warnings: list[list[Warning]]
    refused: dict[int, list[Problem]]


def sent(
    data_map: DataMap, joins: Collection[str], tables: Sequence[Any], some: Sequence[OneRecord], today: date
) -> Taken:
    """`joins` is the tables that the recipe uses."""
    shapes = {t.table: (t.name, {c.name: c.type for c in t.columns}) for t in tables}
    if data_map.main not in shapes:
        raise CannotDoError("The model does not know the main table of its data map.")
    name, types = shapes[data_map.main]
    # Whatever it is kept as, the ID is sent as text
    shapes[data_map.main] = name, {**types, data_map.id: "text"}
    known = [data_map.main, *(join.table for join in data_map.joins if join.table in shapes)]
    rows: dict[str, list[dict[str, Any]]] = {table: [] for table in known}
    made = Taken({}, [], {table: [] for table in known[1:]}, {table: [] for table in known[1:]}, [], {})
    for place, one in enumerate(some):
        given, errors = _given(data_map, shapes, known, one, today)
        if errors:
            made.refused[place] = errors[:MOST]
            continue
        number = len(made.right)
        made.right.append(place)
        made.warnings.append(_warnings(data_map, joins, shapes, given, one, today))
        for table, own in given.items():
            types = shapes[table][1]
            rows[table] += [_plain(row, types) for row in own]
            if table != data_map.main:
                made.whose[table] += [number] * len(own)
        for table in one.unmatched or ():
            made.unmatched.setdefault(table.root, []).append(number)
    for table, own in rows.items():
        name, types = shapes[table]
        made.tables[table] = held(table, name, types, [(today, frame_of(own, types))])
    return made


def _given(
    data_map: DataMap, shapes: Shapes, known: Sequence[str], one: OneRecord, today: date
) -> tuple[Rows, list[Problem]]:
    """Its rows by table, and everything that is wrong with them."""
    if not one.record_id.strip():
        return {}, [(data_map.id, "Enter an ID.")]
    given: dict[str, list[Mapping[str, Any]]] = {table: [] for table in known}
    given[data_map.main].append({**one.record, data_map.id: one.record_id})
    errors: list[Problem] = []
    for related in one.related:
        # One table may come in several parts
        if related.table in given and related.table != data_map.main:
            given[related.table] += related.rows
        else:
            errors.append((related.table, "This table is not in the data map."))
    for table, rows in given.items():
        name, types = shapes[table]
        for i, row in enumerate(rows):
            errors += _problems(row, types, "" if table == data_map.main else f"{name} row {i + 1}: ")
    # What is stored already was accepted as it is, and everyone is scored with it
    if not one.stored:
        errors += _impossible(data_map, one, today)
    return given, errors


def _warnings(
    data_map: DataMap, joins: Collection[str], shapes: Shapes, given: Rows, one: OneRecord, today: date
) -> list[Warning]:
    warnings = _missing(data_map, shapes[data_map.main][1], one)
    unmatched = {table.root for table in one.unmatched or ()}
    warnings += [
        _warning(None, _none(join, shapes[join.table][0].lower(), given[data_map.main][0], unmatched))
        for join in data_map.joins
        if join.table in joins and (join.table in unmatched or not given.get(join.table, ["gone"]))
    ]
    if _already(data_map, one, today):
        warnings.append(_warning(data_map.outcome.column, "The outcome of this record has happened already."))
    return warnings


def _plain(row: Mapping[str, Any], types: Mapping[str, str]) -> dict[str, Any]:
    """An ID may be sent as a number. 451 is "451", and not "451.0"."""
    return {
        c: None
        if v == ""
        else int(v)
        if types[c] != "number" and isinstance(v, float) and v.is_integer()
        else v
        for c, v in row.items()
    }


def _warning(field: str | None, message: str) -> Warning:
    return Warning(field=field, message=message[:500])


def _missing(data_map: DataMap, types: Mapping[str, str], one: OneRecord) -> list[Warning]:
    looked_at = _looked_at(data_map) - {data_map.outcome.column, data_map.outcome.at}
    return [
        _warning(field, f"{label(field)} is missing. The model treats it as unknown.")
        for field in types
        if field in looked_at and _blank(one.record.get(field))
    ]


def _none(join: Join, table: str, own: Mapping[str, Any], unmatched: Collection[str]) -> str:
    """What it means that a table came without rows (FR-118)."""
    if join.table in unmatched:
        return f"Nobody has said which {table} belong to this record, so facts about them are unknown."
    if join.by == "name":
        return f"No {table} were sent. Which are theirs is told by name, so facts about them are unknown."
    if join.by == "id" and not _is_id(own.get(join.main)):
        return f"{label(join.main)} is missing, so facts about {table} are unknown."
    if not join.date:
        return f"Nothing was sent for {table}, so those facts are unknown."
    return f"No {table} were sent, so facts about them count as none."


def _looked_at(data_map: DataMap) -> set[str | None]:
    return {c.name for c in data_map.columns if c.use in ("use", "role")}


def _blank(value: object) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _is_id(value: object) -> bool:
    return not _blank(value) and pl.select(is_id(pl.lit(str(value).strip()))).item()


def _impossible(data_map: DataMap, one: OneRecord, today: date) -> Iterator[tuple[str, str]]:
    start = _day(one.record.get(data_map.start)) if data_map.start else None
    if data_map.start and start and start > today:
        yield data_map.start, "This date is in the future."
    looked_at = _looked_at(data_map)
    for field, value in one.record.items():
        if field in looked_at and isinstance(value, int | float) and value < 0:
            yield field, "This cannot be below zero."


def _already(data_map: DataMap, one: OneRecord, today: date) -> bool:
    value = one.record.get(data_map.outcome.column)
    if data_map.outcome.kind == "yes_no":
        return value is True
    day = _day(value)
    return day is not None and day <= today


def _day(value: object) -> date | None:
    """Written as 2025-03-14 and in no other way, because 03/04 is two different days."""
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        return None
    try:
        day = date.fromisoformat(value)
    except ValueError:
        return None
    return day if FIRST_DAY <= day <= LAST_DAY else None


def _problems(row: Mapping[str, Any], types: Mapping[str, str], where: str) -> Iterator[tuple[str, str]]:
    for field, value in row.items():
        kind = types.get(field)
        said = None
        if kind is None:
            said = "Not a column in the data map."
        elif value is None or value == "":
            continue
        elif kind == "number" and (isinstance(value, bool) or not isinstance(value, int | float)):
            said = "Enter a number."
        elif kind == "date" and _day(value) is None:
            said = "Enter a date such as 2025-03-14."
        elif kind == "yes_no" and not isinstance(value, bool):
            said = "Enter yes or no."
        elif kind not in ("number", "date", "yes_no") and isinstance(value, bool):
            said = "Enter text."
        elif kind not in ("number", "date", "yes_no") and not isinstance(value, str) and abs(value) >= 2**53:
            said = "Send this as text. A number this long loses its last digits."
        if said:
            yield field, where + said
