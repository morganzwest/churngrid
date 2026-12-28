"""Finds everything about one record in the files, and takes it out of them (FR-152, FR-153).

A row belongs to the record under the same rules as when facts are worked out: its ID as it is written comes first, then
the tidied one, and never a value that two records share. Names only count where a person approved them.
"""

import base64
from collections.abc import Callable, Iterable, Mapping
from datetime import date
from typing import Any

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
from churngrid_contract.models import EraseFile, EraseRequest, FilePass, Meant, TraceRequest
from churngrid_service.files import fetch_sealed, send
from churngrid_service.sealed import Sealed

from .blocking import Fits, as_text, means, rows_that_fit
from .copying import fingerprint, parquet
from .parse import LARGEST
from .tidying import is_id, tidy_id

type Report = Callable[[int], None]
MOST_VALUES = 20_000


def _meant(given: Iterable[Meant]) -> dict[str, tuple[frozenset[str], frozenset[str]]]:
    plain = [one.model_dump() for one in given]
    return {one["column"]: (frozenset(one["exact"]), frozenset(one["tidy"])) for one in plain}


def _open(given: FilePass, columns: Iterable[str] | None = None) -> tuple[pa.Table, int, int]:
    """Some of its columns, how many rows it has, and how many of them are kept in one group."""
    with fetch_sealed(given, LARGEST) as file:
        opened = pq.ParquetFile(Sealed(file, base64.b64decode(given.key), given.size or 0))
        about = opened.metadata
        group = about.row_group(0).num_rows if about.num_row_groups else 0
        # A column can be younger than the first copies
        some = None if columns is None else [name for name in columns if name in opened.schema_arrow.names]
        return opened.read(some), about.num_rows, group


def trace(asked: TraceRequest, report: Report) -> dict[str, Any]:
    """The values of one record in some columns, and which of the known ones another record has too."""
    plain = asked.model_dump(include={"id", "record", "columns"})
    columns = list(dict.fromkeys([plain["id"], *plain["columns"]]))
    known = _meant(asked.known)
    rows = 0
    own: dict[str, set[str]] = {name: set() for name in columns}
    exact: dict[str, set[str]] = {name: set() for name in known}
    tidy: dict[str, set[str]] = {name: set() for name in known}
    for i, given in enumerate(asked.parts):
        table, _, _ = _open(given, columns)
        if plain["id"] in table.schema.names:
            mine = pc.fill_null(pc.equal(as_text(table[plain["id"]]), plain["record"]), False)
            rows += pc.sum(mine).as_py() or 0
            for name in table.schema.names:
                values = as_text(table[name])
                own[name].update(v for v in pc.unique(values.filter(mine)).to_pylist() if v)
                has, tidied = known.get(name, (frozenset(), frozenset()))
                if not has and not tidied:
                    continue
                for value in filter(None, pc.unique(values.filter(pc.invert(mine))).to_pylist()):
                    if value in has:
                        exact[name].add(value)
                    if is_id(value) and (short := tidy_id(value)) in tidied:
                        tidy[name].add(short)
        report(100 * (i + 1) // len(asked.parts))
    return {
        "rows": rows,
        "own": [
            {"column": name, "exact": sorted(values), "tidy": sorted({tidy_id(v) for v in values if is_id(v)})}
            for name, values in own.items()
        ],
        "shared": [{"column": name, "exact": sorted(exact[name]), "tidy": sorted(tidy[name])} for name in known],
    }


def erase(asked: EraseRequest, report: Report) -> dict[str, Any]:
    plain = asked.model_dump(include={"key", "tell", "show"})
    fits = {name: means(*values) for name, values in _meant(asked.meant).items()}
    told: dict[str, set[str]] = {name: set() for name in plain["tell"]}
    files: list[dict[str, Any]] = []
    shown: list[dict[str, Any]] = []
    for i, one in enumerate(asked.files):
        found, gone = _one(one, plain["key"], fits)
        files.append(found)
        if gone is not None:
            for name, values in told.items():
                if name in gone.schema.names:
                    fresh = filter(None, pc.unique(as_text(gone[name])).to_pylist())
                    values.update(list(fresh)[: MOST_VALUES - len(values)])
            some = gone.slice(0, plain["show"] - len(shown)).to_pylist()
            shown += [{"file": i, "row": {name: _said(value) for name, value in row.items()}} for row in some]
        report(100 * (i + 1) // len(asked.files))
    return {
        "files": files,
        "told": [{"column": name, "values": sorted(values)} for name, values in told.items()],
        "shown": shown,
    }


def _one(one: EraseFile, key: str | None, fits: Mapping[str, Fits]) -> tuple[dict[str, Any], pa.Table | None]:
    looked, rows, group = _open(one.file, fits)
    found = rows_that_fit(looked, fits) if looked.num_columns else np.zeros(rows, bool)
    erased = int(found.sum())
    if not erased and one.model_dump(include={"rows"})["rows"] in (None, rows):
        return {"rows": rows, "erased": 0, "fingerprint": None, "written": None}, None
    table, _, _ = _open(one.file)
    left = table.filter(pa.array(~found))
    # With nothing to erase, an earlier try has written this file and nobody has heard what it holds now
    written = send(one.into, parquet(left, key, group)) if erased and one.into else None
    said = {"rows": left.num_rows, "erased": erased, "fingerprint": fingerprint(left), "written": written}
    return said, table.filter(pa.array(found)) if erased else None


def _said(value: Any) -> Any:
    return value.isoformat() if isinstance(value, date) else value
