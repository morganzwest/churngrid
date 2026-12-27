"""What the app asks for when a source is somebody's own database: a first look, and a copy of one table."""

import base64
import tempfile
from collections.abc import Callable
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
from churngrid_contract.models import ConnectRequest, ConnectResult, TableCopyRequest, TableCopyResult
from churngrid_service.files import fetch_sealed
from churngrid_service.sealed import Sealed

from .copying import Copy
from .parse import LARGEST
from .postgres import Column, Postgres, Table, look, settle
from .refusal import RefusedError
from .table import Notes
from .way_out import NoConnectionError

type Report = Callable[[int], None]


def connect(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Tries to sign in, and says which tables there are (FR-33)."""
    asked = ConnectRequest.model_validate(body)
    try:
        with Postgres(asked.database, 300) as db:
            found = {"found": look(db, report)}
    except NoConnectionError as error:
        found = {"failed": error.problem}
    return ConnectResult.model_validate(found).model_dump(exclude_unset=True)


def copy_table(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Copies one table into parts, asking only for the rows that changed since the last copy where that is safe."""
    asked = TableCopyRequest.model_validate(body)
    try:
        with Postgres(asked.database, 3000) as db:
            found = _copy(db, asked, report)
    except NoConnectionError as error:
        found = {"failed": error.problem}
    except RefusedError as error:
        found = {"refused": {"title": error.title, "text": error.text}}
    return TableCopyResult.model_validate(found).model_dump(exclude_unset=True)


def _copy(db: Postgres, asked: TableCopyRequest, report: Report) -> dict[str, Any]:
    plan = asked.plan
    # Plain values. Some of them are wrapped in classes of their own
    key, last = (plan.model_dump(include={"key", "last"})[name] for name in ("key", "last"))
    table = next((t for t in db.tables() if t.shown == asked.table), None)
    if table is None:
        title = f"There is no table called “{asked.table[:60]}” any more"
        return {"refused": {"title": title, "text": "It was removed or renamed, or this sign-in may not read it."}}
    here = {column.shown: column for column in table.columns}
    missing = [column.name for column in plan.columns if column.keep and column.name not in here]
    shape = {"missing": missing, "added": _added(db, table, {column.name for column in plan.columns})}
    if missing:
        return {"shape": shape}
    kept = [here[column.name] for column in plan.columns if column.keep]
    changed, since = table.changed, asked.since
    until = since.mark.until if since and changed and since.mark.column == changed.name else None
    rows, moved, silent, latest = db.state(table, changed, until) if changed else (table.rows, 0, 0, None)
    # Asking for a large share of the rows costs as much as asking for all of them, and then nothing is assumed
    made = notes = None
    with tempfile.TemporaryFile() as first, tempfile.TemporaryFile() as second:
        if until and not silent and moved <= rows // 4:
            made, notes = Copy(plan.columns, key, first), Notes()
            if not _changes(db, made, notes, table, kept, asked, until, rows):
                made = None
        whole = made is None
        if made is None or notes is None:
            made, notes = Copy(plan.columns, key, second), Notes()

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
        **({"shape": shape} if shape["added"] else {}),
    }


def _added(db: Postgres, table: Table, known: set[str]) -> list[dict[str, Any]]:
    """Columns nobody has seen before, with what a sample of them holds (FR-46)."""
    new = [column for column in table.columns if column.shown not in known][:200]
    if not new or (seen := db.sample(table, new)) is None:
        return []
    return [settle(column, found) for column, found in zip(new, seen.result()["columns"], strict=True)]


def _changes(
    db: Postgres,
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
    key = [column.shown for column in table.key]
    if not key or any(name not in made.schema.names for name in key) or not table.changed or not asked.since:
        return False
    fresh: list[pa.Table] = []
    db.since(table, kept, table.changed, until, lambda batch: fresh.append(made.typed(batch)), notes)
    new = pa.concat_tables([made.schema.empty_table(), *fresh]).combine_chunks()
    if made.counts.misfits or notes.shortened or any(new[name].null_count for name in key):
        return False
    ids = new.select(key)
    for given in asked.since.parts:
        with fetch_sealed(given, LARGEST) as file:
            part = pq.read_table(Sealed(file, base64.b64decode(given.key), given.size or 0))
        if part.schema.remove_metadata() != made.schema:
            return False
        made.put(part.join(ids, key, join_type="left anti").select(made.schema.names).cast(made.schema))
    made.put(new)
    return made.counts.rows == rows
