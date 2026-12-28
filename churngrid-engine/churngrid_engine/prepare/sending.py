"""One record that was sent, checked against the data map (FR-81) and laid out like a copy of the tables."""

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

from churngrid_contract.models import DataMap, OneRecord, Warning
from churngrid_service.errors import CannotDoError

from .tables import Table, frame_of, held
from .wording import label


class RecordRefusedError(CannotDoError):
    def __init__(self, errors: Sequence[tuple[str, str]]) -> None:
        super().__init__("The record has problems.")
        self.errors = list(errors)


def sent(
    data_map: DataMap, tables: Sequence[Any], one: OneRecord, today: date
) -> tuple[dict[str, Table], list[Warning]]:
    shapes = {t.table: (t.name, {c.name: c.type for c in t.columns}) for t in tables}
    if data_map.main not in shapes:
        raise CannotDoError("The model does not know the main table of its data map.")
    name, types = shapes[data_map.main]
    errors = _problems(one.record, types, "")
    start = one.record.get(data_map.start) if data_map.start else None
    if isinstance(start, str) and _is_day(start) and date.fromisoformat(start[:10]) > today:
        errors.append((data_map.start, "This date is in the future."))
    looked_at = {c.name for c in data_map.columns if c.use in ("use", "role")}
    outcome = {data_map.outcome.column, data_map.outcome.at}
    errors += [
        (field, "This cannot be below zero.")
        for field, value in one.record.items()
        if field in looked_at and isinstance(value, int | float) and value < 0
    ]
    given = {data_map.main: [_with_id(data_map, one)]}
    warnings = [
        _warning(field, f"{label(field)} is missing. The model treats it as unknown.")
        for field in types
        if field in looked_at - outcome and one.record.get(field) in (None, "")
    ]
    related = {given.table: given.rows for given in one.related}
    unmatched = {table.root for table in one.unmatched or ()}
    errors += [(table, "This table is not in the data map.") for table in related if table not in shapes]
    for join in data_map.joins:
        if join.table not in shapes:
            continue
        name, types = shapes[join.table]
        rows = related.get(join.table, [])
        for i, row in enumerate(rows):
            errors += _problems(row, types, f"{name} row {i + 1}: ")
        given[join.table] = rows
        if join.on and not rows:
            said = f"No {name.lower()} were sent, so facts about them count as none."
            if join.table in unmatched:
                said = (
                    f"Nobody has said which {name.lower()} belong to this record, "
                    "so facts about them are unknown."
                )
            elif not join.date:
                said = f"Nothing was sent for {name.lower()}, so those facts are unknown."
            warnings.append(_warning(None, said))
    if errors:
        raise RecordRefusedError(errors)
    made = {}
    for table, rows in given.items():
        name, types = shapes[table]
        made[table] = held(
            table, name, types, [(today, frame_of([_plain(row, types) for row in rows], types))]
        )
    if _already(data_map, one, today):
        warnings.append(_warning(data_map.outcome.column, "The outcome of this record is known already."))
    return made, warnings


def _with_id(data_map: DataMap, one: OneRecord) -> dict[str, Any]:
    return {**one.record, data_map.id: one.record_id}


def _plain(row: Mapping[str, Any], types: Mapping[str, str]) -> dict[str, Any]:
    """An ID may be sent as a number. 451 is "451", and not "451.0"."""
    return {
        c: int(v) if types[c] != "number" and isinstance(v, float) and v.is_integer() else v
        for c, v in row.items()
    }


def _warning(field: str | None, message: str) -> Warning:
    return Warning(field=field, message=message[:500])


def _already(data_map: DataMap, one: OneRecord, today: date) -> bool:
    value = one.record.get(data_map.outcome.column)
    if data_map.outcome.kind == "yes_no":
        return value is not None
    return isinstance(value, str) and _is_day(value) and date.fromisoformat(value[:10]) <= today


def _is_day(value: str) -> bool:
    try:
        date.fromisoformat(value[:10])
    except ValueError:
        return False
    return True


def _problems(row: Mapping[str, Any], types: Mapping[str, str], where: str) -> list[tuple[str, str]]:
    found = []
    for field, value in row.items():
        kind = types.get(field)
        said = None
        if kind is None:
            said = "Not a column in the data map."
        elif value is None or value == "":
            continue
        elif kind == "number" and (isinstance(value, bool) or not isinstance(value, int | float)):
            said = "Enter a number."
        elif kind == "date" and not (isinstance(value, str) and _is_day(value)):
            said = "Enter a date such as 2025-03-14."
        elif kind == "yes_no" and not isinstance(value, bool):
            said = "Enter yes or no."
        elif kind not in ("number", "date", "yes_no") and isinstance(value, bool):
            said = "Enter text."
        if said:
            found.append((field, where + said))
    return found
