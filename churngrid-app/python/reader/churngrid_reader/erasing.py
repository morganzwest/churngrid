"""Finds everything about one record in the files, and takes it out of them (FR-152, FR-153).

A row belongs to the record under the same rules as when facts are worked out: its ID as it is written comes first, then
the tidied one, and never a value that two records share. Names only count where a person approved them.
"""

import base64
import hashlib
import json
from collections.abc import Callable, Iterable, Mapping
from datetime import date
from typing import Any

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
from churngrid_contract.models import AlikeRequest, EraseFile, EraseRequest, FilePass, Meant, TraceRequest
from churngrid_service.files import fetch_sealed, send
from churngrid_service.sealed import Sealed

from .blocking import Fits, as_text, means, rows_that_fit
from .copying import fingerprint, parquet
from .parse import LARGEST
from .tidying import is_id, tidy_id

type Report = Callable[[int], None]
MOST_VALUES = 20_000
MOST_NOTES = 200_000
# All that is said crosses in one line, which has a limit
MOST_SHOWN = 4 * 1024 * 1024
# What Unicode calls white space. `str.strip` alone takes away more
_SPACE = (
    "\t\n\v\f\r \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000"
)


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
    """The values of some rows in some columns, and which of the known ones any other row has too."""
    columns = list(dict.fromkeys(asked.model_dump(include={"columns"})["columns"]))
    fits = {name: means(*values) for name, values in _meant(asked.meant).items()}
    known = _meant(asked.known)
    rows = 0
    own: dict[str, set[str]] = {name: set() for name in columns}
    exact: dict[str, set[str]] = {name: set() for name in known}
    tidy: dict[str, set[str]] = {name: set() for name in known}
    for i, given in enumerate(asked.parts):
        table, _, _ = _open(given, dict.fromkeys([*columns, *fits]))
        if table.num_columns:
            mine = pa.array(rows_that_fit(table, fits))
            rows += pc.sum(mine).as_py() or 0
            for name in [c for c in columns if c in table.schema.names]:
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
    plain = asked.model_dump(include={"key", "tell", "notes", "show"})
    fits = {name: means(*values) for name, values in _meant(asked.meant).items()}
    told: dict[str, set[str]] = {name: set() for name in plain["tell"]}
    files: list[dict[str, Any]] = []
    notes: set[str] = set()
    # A row that did not change is in the files of many copies
    shown: dict[str, dict[str, Any]] = {}
    size, cut = 0, False
    for i, one in enumerate(asked.files):
        found, gone = _one(one, plain["key"], fits)
        files.append(found)
        if gone is not None:
            for name, values in told.items():
                if name in gone.schema.names:
                    fresh = filter(None, pc.unique(as_text(gone[name])).to_pylist())
                    values.update(list(fresh)[: MOST_VALUES - len(values)])
            for name in plain["notes"]:
                if name in gone.schema.names and len(notes) < MOST_NOTES:
                    fresh = filter(None, pc.unique(as_text(gone[name])).to_pylist())
                    notes.update([note_key(text) for text in fresh][: MOST_NOTES - len(notes)])
            for row in gone.to_pylist() if plain["show"] and not cut else []:
                said = {name: _said(value) for name, value in row.items()}
                as_one = json.dumps(said)
                if as_one in shown:
                    continue
                size += len(as_one)
                cut = len(shown) == plain["show"] or size > MOST_SHOWN
                if cut:
                    break
                shown[as_one] = {"file": i, "row": said}
        report(100 * (i + 1) // len(asked.files))
    return {
        "files": files,
        "told": [{"column": name, "values": sorted(values)} for name, values in told.items()],
        "notes": sorted(notes),
        "shown": list(shown.values()),
        "cut": cut,
    }


def alike(asked: AlikeRequest, report: Report) -> dict[str, Any]:
    """Every way in which these files write an ID. Only a person can say which of them are the same record."""
    called = asked.model_dump(include={"name"})["name"]
    fits = {name: means(*values) for name, values in _meant([asked.meant]).items()}
    (column,) = fits
    found: dict[str, dict[str, Any]] = {}
    for i, given in enumerate(asked.files):
        table, _, _ = _open(given, dict.fromkeys([column, called or column]))
        if column in table.schema.names:
            mine = table.filter(pa.array(rows_that_fit(table, fits)))
            ids = as_text(mine[column]).to_pylist()
            names = as_text(mine[called]).to_pylist() if called in mine.schema.names else [None] * len(ids)
            for one, name in zip(ids, names, strict=True):
                seen = found.setdefault(one, {"id": one, "name": None, "first": i})
                seen.update(last=i, name=name or seen["name"])
        report(100 * (i + 1) // len(asked.files))
    return {"found": [found[one] for one in sorted(found)]}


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


def note_key(text: str) -> str:
    """What an answer about a note is kept under. `packages/enrich` and the engine work out the same."""
    return hashlib.sha256(text.strip(_SPACE).encode()).hexdigest()[:16]


def _said(value: Any) -> Any:
    return value.isoformat() if isinstance(value, date) else value
