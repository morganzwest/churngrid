"""The rows a version learned from, frozen in one file (FR-63)."""

import base64
import hashlib
import io
import json
from collections.abc import Iterable
from datetime import date

import numpy as np
import polars as pl
import pyarrow.parquet as pq
from churngrid_contract.models import Fact, FilePass
from churngrid_service.errors import CannotDoError
from churngrid_service.files import fetch_sealed, send
from churngrid_service.sealed import DamagedFileError, Sealed

from .facts import AS_OF, PREPARE_VERSION, RECORD, History

LARGEST = 4 * 1024**3
CONTACT, ON = "contact", "on"
_ABOUT = b"churngrid"


def fingerprint(history: History) -> str:
    """Of what the rows hold and what they mean, and not of the file, which could change with the program
    that writes it."""
    seen = hashlib.sha256(_described(history))
    rows = history.rows
    for name, column in zip(rows.columns, rows.iter_columns(), strict=True):
        seen.update(f"{name}\0{column.dtype}\0{len(column)}\0".encode())
        seen.update(np.packbits(column.is_not_null().to_numpy()).tobytes())
        if column.dtype == pl.String:
            text = column.fill_null("")
            seen.update(text.str.len_bytes().to_numpy().astype("<u4").tobytes())
            seen.update("".join(text.to_list()).encode())
        else:
            seen.update(column.to_physical().cast(pl.Float64).fill_null(0).to_numpy().astype("<f8").tobytes())
    return seen.hexdigest()


def contacted(history: History, contacts: Iterable[tuple[str, date]]) -> int:
    """The rows whose record somebody contacted while its outcome was still open. That may have changed the
    outcome, and the rows do not say so (FR-95)."""
    made = pl.DataFrame(list(contacts), schema={CONTACT: pl.String, ON: pl.Date}, orient="row")
    rows = history.rows.select(RECORD, AS_OF).with_row_index()
    since = pl.col(ON) - pl.col(AS_OF)
    return (
        rows.join(made, left_on=RECORD, right_on=CONTACT)
        .filter(since >= pl.duration(days=0), since < pl.duration(days=history.horizon))["index"]
        .n_unique()
    )


def save(history: History, given: FilePass) -> tuple[str, int]:
    """Gives back the fingerprint of the rows and the size of the file."""
    held = io.BytesIO()
    table = history.rows.to_arrow().replace_schema_metadata({_ABOUT: _described(history)})
    pq.write_table(table, held, compression="zstd")
    held.seek(0)
    size = send(given, iter(lambda: held.read(1024 * 1024), b""))["size"]
    return fingerprint(history), int(size)


def _described(history: History) -> bytes:
    about = {
        "facts": [json.loads(fact.to_json()) for fact in history.facts],
        "horizon": history.horizon,
        "today": history.today.isoformat(),
        "dated": history.dated,
        "prepare": PREPARE_VERSION,
    }
    return json.dumps(about, sort_keys=True).encode()


def load(given: FilePass, wanted: str) -> History:
    """Refuses a file that is not the one the fingerprint was made of."""
    with fetch_sealed(given, LARGEST) as file:
        table = pq.read_table(Sealed(file, base64.b64decode(given.key), given.size or 0))
    rows = pl.from_arrow(table)
    try:
        about = json.loads((table.schema.metadata or {})[_ABOUT])
        if about["prepare"] != PREPARE_VERSION:
            raise CannotDoError("This dataset was made by another version of the engine. Make it again.")
        assert isinstance(rows, pl.DataFrame)  # noqa: S101
        facts = tuple(Fact.model_validate_json(json.dumps(fact)) for fact in about["facts"])
        history = History(facts, rows, about["horizon"], date.fromisoformat(about["today"]), about["dated"])
    except (KeyError, TypeError, ValueError):
        raise DamagedFileError from None
    if fingerprint(history) != wanted:
        raise DamagedFileError
    return history
