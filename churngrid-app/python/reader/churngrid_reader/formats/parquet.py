"""Parquet, which already knows its names and types. Everything becomes text here, like every other kind of file."""

import json
from collections.abc import Callable
from typing import BinaryIO

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from churngrid_reader.refusal import RefusedError, damaged
from churngrid_reader.table import CELLS_AT_ONCE, COLUMNS, Give, Notes, names, text_of, tidy, too_wide


def _text(column: pa.Array) -> pa.Array:
    kind = column.type
    if pa.types.is_dictionary(kind):
        return _text(column.dictionary_decode())
    if pa.types.is_string(kind) or pa.types.is_large_string(kind):
        return column.cast(pa.string())
    if pa.types.is_boolean(kind):
        return pc.if_else(column, "Yes", "No").cast(pa.string())
    if pa.types.is_timestamp(kind):
        # The moment itself, in UTC. Half a second never decides anything here
        return (
            column.cast(pa.timestamp("s", kind.tz), safe=False)
            .cast(pa.int64())
            .cast(pa.timestamp("s"))
            .cast(pa.string())
        )
    if pa.types.is_integer(kind) or pa.types.is_date(kind) or pa.types.is_time(kind):
        return column.cast(pa.string())
    return pa.array([_one(value) for value in column.to_pylist()], pa.string())


def _one(value: object) -> str | None:
    if isinstance(value, dict | list):
        return json.dumps(value, ensure_ascii=False, default=text_of)
    text = text_of(value)
    return text and text.encode("utf-8", "replace").decode()


def read(file: BinaryIO, give: Give, position: Callable[[int], None]) -> Notes:
    notes = Notes()
    try:
        source = pq.ParquetFile(file, pre_buffer=False, buffer_size=1024 * 1024)
        schema = source.schema_arrow
        if len(schema.names) > COLUMNS:
            raise too_wide(len(schema.names))
        total = source.metadata.num_rows
        if not total or not schema.names:
            raise RefusedError("This file is empty", "It has no rows. Export it again.", empty=True)
        columns = names(schema.names)
        most = max(1, min(20_000, CELLS_AT_ONCE // len(columns)))
        for batch in source.iter_batches(batch_size=most, use_threads=False):
            give(pa.record_batch([tidy(_text(column), notes) for column in batch.columns], names=columns))
            notes.rows += batch.num_rows
            position(100 * notes.rows // max(total, notes.rows))
    except MemoryError:
        raise
    except (pa.ArrowException, OSError, ValueError, OverflowError):
        raise damaged() from None
    return notes


def warm_up() -> None:
    """Runs everything once. Some of it is only loaded when it is first used."""
    import io

    held = io.BytesIO()
    pq.write_table(pa.table({"a": ["x", None], "b": [1.5, 2.0]}), held, compression="zstd")
    read(held, lambda _: None, lambda _: None)
