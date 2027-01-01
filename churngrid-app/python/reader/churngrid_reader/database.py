"""What the app asks for when a source is somebody's own database, bucket or HubSpot: a look, and a copy of a table."""

import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

import pyarrow as pa
from churngrid_contract.models import (
    ConnectRequest,
    ConnectResult,
    DatabasePass,
    TableCompareRequest,
    TableCompareResult,
    TableCopyRequest,
    TableCopyResult,
)

from . import s3
from .comparing import Comparing
from .connector import Column, Connector, Database, Table, look, settle, worth
from .copying import Copy, left_out, read_part, source_name
from .hubspot import HubSpot
from .mysql import MySql
from .postgres import Postgres
from .refusal import RefusedError
from .sqlserver import SqlServer
from .table import COLUMNS, Notes
from .way_out import NoConnectionError

type Report = Callable[[int], None]
KINDS: dict[str, type[Connector]] = {
    **{"postgres": Postgres, "mysql": MySql, "sqlserver": SqlServer},
    "hubspot": HubSpot,
}


def sign_in(given: DatabasePass, seconds: float) -> Connector:
    return KINDS[given.kind](given, seconds)


def connect(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Tries to sign in, and says which tables there are (FR-33)."""
    asked = ConnectRequest.model_validate(body)
    try:
        if asked.database.bucket:
            found = {"found": s3.look(asked.database, report)}
        else:
            with sign_in(asked.database, 300) as db:
                found = {"found": look(db, asked.database.kind, report)}
    except NoConnectionError as error:
        found = {"failed": error.problem}
    return ConnectResult.model_validate(found).model_dump(exclude_unset=True)


def copy_table(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Copies one table into parts, asking only for the rows that changed since the last copy where that is safe."""
    asked = TableCopyRequest.model_validate(body)
    try:
        if asked.database.bucket:
            found = s3.copy(asked, report)
        else:
            with sign_in(asked.database, 3000) as db:
                table = _table(db, asked)
                with _all_or_nothing(table):
                    found = _copy(db, table, asked, report)
    except NoConnectionError as error:
        found = {"failed": error.problem}
    except RefusedError as error:
        found = {"refused": {"title": error.title, "text": error.text}}
    return TableCopyResult.model_validate(found).model_dump(mode="json", exclude_unset=True)


def compare_table(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Lays the rows of a table beside those of the last copy, when its columns are not the same any more."""
    asked = TableCompareRequest.model_validate(body)
    try:
        if asked.database.bucket:
            found = {"found": s3.compare(asked, report)}
        else:
            with sign_in(asked.database, 3000) as db:
                table = _table(db, asked)
                with _all_or_nothing(table):
                    found = {"found": _compare(db, table, asked, report)}
    except NoConnectionError as error:
        found = {"failed": error.problem}
    except RefusedError as error:
        found = {"refused": {"title": error.title, "text": error.text}}
    return TableCompareResult.model_validate(found).model_dump(exclude_unset=True)


def _compare(db: Connector, table: Table, asked: TableCompareRequest, report: Report) -> dict[str, Any]:
    known = {source_name(column): column.keep for column in asked.plan}
    # Those that were copied come first, so that none of them seems to be gone because there are many others
    room = 200 - sum(known.get(column.shown, False) for column in table.columns)
    new = [column.shown for column in table.columns if column.shown not in known and not column.spare][: max(0, room)]
    columns = [column for column in table.columns if known.get(column.shown) or column.shown in new]
    if not columns:
        raise RefusedError(
            "None of the copied columns is left",
            "They were removed or renamed. Add this table again as a new source.",
        )
    made, notes = Comparing(asked.plan, asked.model_dump(include={"key"})["key"], asked.last), Notes()

    def add(batch: pa.RecordBatch) -> None:
        made.add(batch)
        report(95 * notes.rows // max(1, table.rows, notes.rows))

    db.whole(table, columns, add, notes)
    if not notes.rows:
        add(pa.record_batch([pa.array([], pa.string()) for _ in columns], names=[c.shown for c in columns]))
    result = made.result()
    by_name = {column.shown: column for column in columns}
    return {**result, "columns": [settle(by_name[found["name"]], found) for found in result["columns"]]}


def _table(db: Connector, asked: TableCopyRequest | TableCompareRequest) -> Table:
    table = next((t for t in db.tables() if t.shown == asked.table), None)
    if table is None:
        raise RefusedError(
            f"There is no table called “{asked.table[:60]}” any more",
            "It was removed or renamed, or this sign-in may not read it.",
        )
    # A part would pass for the whole, so somebody has to want it
    if table.sight == "part" and not asked.partly:
        raise NoConnectionError("hidden-rows")
    db.ready(table)
    return table


@contextmanager
def _all_or_nothing(table: Table) -> Iterator[None]:
    """Says so when a view runs into hidden rows that the catalogue does not show. Then nobody can agree to a part."""
    try:
        yield
    except NoConnectionError as error:
        # A table itself only gets here if its policies changed a moment ago. The next look finds them
        if error.problem != "hidden-rows" or table.solid:
            raise
        # A policy for every row would not help, because the server stops at any policy and not only at one that hides
        raise RefusedError(
            f"Rows that “{table.shown[:60]}” needs may be hidden from this sign-in",
            "This view uses a function that reads a table with row-level security, so it cannot be copied in part."
            " Ask whoever runs the database for BYPASSRLS on the role of this sign-in, and sync again."
            " Or add the tables behind the view as a new source. Earlier copies may lack rows too.",
        ) from error


def _copy(db: Connector, table: Table, asked: TableCopyRequest, report: Report) -> dict[str, Any]:
    plan = asked.plan
    # Plain values. Some of them are wrapped in classes of their own
    key, last = (plan.model_dump(include={"key", "last"})[name] for name in ("key", "last"))
    here = {column.shown: column for column in table.columns}
    missing = [column.name for column in plan.columns if column.keep and source_name(column) not in here]
    shape = {"missing": missing, "added": _added(db, table, {source_name(column) for column in plan.columns})}
    if missing:
        return {"shape": shape}
    kept = [here[source_name(column)] for column in plan.columns if column.keep]
    changed, since = table.changed, asked.since
    until = since.mark.until if since and changed and since.mark.column == changed.name else None
    rows, moved, silent, latest = db.state(table, changed, until) if changed else (table.rows, 0, 0, None)
    # Asking for a large share of the rows costs as much as asking for all of them, and then nothing is assumed
    made = notes = None
    with tempfile.TemporaryFile() as first, tempfile.TemporaryFile() as second:
        if until and not silent and moved <= rows // 4:
            made, notes = Copy(plan.columns, key, first, plan.blocked), Notes()
            if not _changes(db, made, notes, table, kept, asked, until, rows):
                made = None
        whole = made is None
        if made is None or notes is None:
            made, notes = Copy(plan.columns, key, second, plan.blocked), Notes()

            def add(batch: pa.RecordBatch, into: Copy = made) -> None:
                into.add(batch)
                report(80 * into.counts.rows // max(1, rows, into.counts.rows))

            db.whole(table, kept, add, notes)
        parts = made.finish(last, plan.parts, lambda p: report(80 + p // 5))
    return {
        "copied": made.result(parts, 0, notes.shortened),
        "whole": whole,
        "asked": notes.rows,
        "mark": {"column": changed.name, "until": latest} if changed and latest and not silent else None,
        "shape": shape,
        **({"sight": table.sight} if table.sight else {}),
    }


def _added(db: Connector, table: Table, known: set[str]) -> list[dict[str, Any]]:
    """Columns nobody has seen before, with what a sample of them holds (FR-46)."""
    new = [column for column in table.columns if column.shown not in known]
    new = [column for column in new if not column.spare][:COLUMNS] + [column for column in new if column.spare]
    if not new:
        return []
    try:
        seen = db.sample(table, new)
    except NoConnectionError as error:
        # A database raises only when its connection is of no more use
        if isinstance(db, Database) or error.problem == "not-connected":
            raise
        # They are looked at again with the next copy, and this one can do without
        return []
    if seen is None:
        return []
    found = seen[0].result()["columns"]
    return [settle(new[i], found[i]) for i in worth(new, found, COLUMNS - len(known))]


def _changes(
    db: Connector,
    made: Copy,
    notes: Notes,
    table: Table,
    kept: list[Column],
    asked: TableCopyRequest,
    until: str,
    rows: int,
) -> bool:
    """The last copy, with the changed rows put in place of the old ones. False when that does not add up.

    A row that was deleted leaves no trace of itself, but then there are fewer rows in the database than here.
    """
    # The database knows its key by the names of today
    ours = {source_name(column): column.name for column in asked.plan.columns if column.keep}
    key = [ours.get(column.shown, "") for column in table.key]
    if not key or any(name not in made.schema.names for name in key) or not table.changed or not asked.since:
        return False
    fresh: list[pa.Table] = []
    db.since(table, kept, table.changed, until, lambda batch: fresh.append(made.typed(batch)), notes)
    new = pa.concat_tables([made.schema.empty_table(), *fresh]).combine_chunks()
    if made.counts.misfits or notes.shortened or any(new[name].null_count for name in key):
        return False
    # One that was erased can have been written anew by an ID that is only like it, which leaves the same number of rows
    if made.counts.alike:
        return False
    ids = new.select(key)
    gone = [ids.slice(0, 0)]
    for given in asked.since.parts:
        part = read_part(given)
        if part.schema.remove_metadata() != made.schema:
            return False
        gone.append(part.join(ids, key, join_type="left semi").select(key))
        made.put(part.join(ids, key, join_type="left anti").select(made.schema.names).cast(made.schema))
    made.put(new)
    # Two that differ only in a way that is not kept, such as a space at the end, would both make way for one
    if not (_all_differ(ids) and _all_differ(pa.concat_tables(gone))):
        return False
    # The table still has the rows of whoever was erased. Were there more of them now, or fewer, all would be read again
    made.counts.blocked, made.counts.alike = left_out(asked.since)
    return made.counts.rows + made.counts.blocked == rows


def _all_differ(rows: pa.Table) -> bool:
    return rows.group_by(rows.column_names).aggregate([]).num_rows == rows.num_rows
