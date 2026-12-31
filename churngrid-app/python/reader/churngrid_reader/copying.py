"""Makes one copy of one table: typed, split into parts by record, and only the parts that changed (FR-44).

The parts are Parquet, sorted by record, with a small group of rows at a time and the first and last record of each
group written down. Whoever wants one record reads the end of one part and one group.
"""

import base64
import hashlib
import io
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import IO, Any
from zlib import crc32

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
from churngrid_contract.models import Blocked, ColumnPlan, FilePass, Since
from churngrid_service.files import fetch_sealed, send
from churngrid_service.sealed import Sealed
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .blocking import Block
from .parse import LARGEST
from .profile import COUNTED
from .refusal import RefusedError
from .values import dates, numbers, trim, yes_no

MOST_PARTS = 256
ROWS_IN_PART = 50_000
ROWS_IN_GROUP = 2_000
HELD = 256 * 1024 * 1024
# As text, or as it is kept. About two hundred million rows of ten short columns
LARGEST_TABLE = 20 * 1024**3
TYPES = {"number": pa.float64(), "date": pa.date32(), "yes_no": pa.bool_()}


def too_large() -> RefusedError:
    return RefusedError(
        "This table is too large", f"ChurnGrid copies up to {LARGEST_TABLE // 1024**3} GB of one table."
    )


def source_name(plan: ColumnPlan) -> str:
    """What the source calls a column. Here it keeps the name it was given first."""
    return plan.called or plan.name


def read_part(given: FilePass, columns: list[str] | None = None) -> pa.Table:
    """One part of an earlier copy, or only some columns of it."""
    with fetch_sealed(given, LARGEST) as file:
        return pq.read_table(Sealed(file, base64.b64decode(given.key), given.size or 0), columns=columns)


def typed(column: pa.Array, plan: ColumnPlan) -> pa.Array:
    match plan.type:
        case "number":
            return numbers(column, bool(plan.writing.comma_decimal))
        case "date":
            first = plan.writing.day_first
            return dates(column, first is None or first, bool(plan.writing.serial))
        case "yes_no":
            return yes_no(column)
        case _:
            return trim(column)


def how_many(rows: int, last: int) -> int:
    """Enough parts that each stays small. The number of the last copy is kept while it is anywhere near right,
    because every part is written again when it changes."""
    if last and rows / last <= 2 * ROWS_IN_PART and (last == 1 or rows / last >= ROWS_IN_PART / 5):
        return last
    parts = 1
    while parts < MOST_PARTS and rows / parts > ROWS_IN_PART:
        parts *= 2
    return parts


def places(keys: pa.Array) -> np.ndarray:
    """Which of the 256 parts each row belongs to. `packages/sources` works out the same in TypeScript."""
    return np.fromiter((crc32(k.encode()) % MOST_PARTS if k else 0 for k in keys.to_pylist()), np.uint8, len(keys))


def one(column: pa.ChunkedArray) -> pa.Array:
    """A whole column in one piece."""
    return pa.concat_arrays(column.chunks) if column.num_chunks else pa.array([], column.type)


def fingerprint(table: pa.Table) -> str:
    """Of what the rows hold, and not of the file, which could change with the program that writes it."""
    seen = hashlib.sha256()
    for name, column in zip(table.schema.names, table.columns, strict=True):
        whole = one(column)
        seen.update(f"{name}\0{whole.type}\0{len(whole)}\0".encode())
        seen.update(np.packbits(whole.is_valid().to_numpy(zero_copy_only=False)).tobytes())
        if pa.types.is_string(whole.type) or pa.types.is_large_string(whole.type):
            text = pc.fill_null(whole, "")
            seen.update(pc.binary_length(text).to_numpy(zero_copy_only=False).astype("<i4").tobytes())
            seen.update("".join(text.to_pylist()).encode())
        elif pa.types.is_boolean(whole.type):
            seen.update(np.packbits(pc.fill_null(whole, False).to_numpy(zero_copy_only=False)).tobytes())
        else:
            plain = whole.cast(pa.int32()) if pa.types.is_date32(whole.type) else whole
            seen.update(pc.fill_null(plain, 0).to_numpy(zero_copy_only=False).astype("<f8").tobytes())
    return seen.hexdigest()


class _Scratch:
    """Rows that do not fit in memory, encrypted with a key that never leaves it."""

    def __init__(self, file: IO[bytes]) -> None:
        self._file = file
        self._lock = AESGCM(AESGCM.generate_key(256))
        self._count = 0
        self._where: list[list[tuple[int, int, int]]] = [[] for _ in range(MOST_PARTS)]

    def put(self, place: int, table: pa.Table) -> None:
        sink = pa.BufferOutputStream()
        with pa.ipc.new_stream(sink, table.schema) as stream:
            stream.write_table(table)
        locked = self._lock.encrypt(self._count.to_bytes(12), sink.getvalue().to_pybytes(), None)
        at = self._file.seek(0, io.SEEK_END)
        # A small file can hold the same value a thousand million times
        if at + len(locked) > LARGEST_TABLE:
            raise too_large()
        self._where[place].append((self._count, at, len(locked)))
        self._file.write(locked)
        self._count += 1

    def take(self, place: int) -> Iterator[pa.Table]:
        for number, at, length in self._where[place]:
            self._file.seek(at)
            with pa.ipc.open_stream(self._lock.decrypt(number.to_bytes(12), self._file.read(length), None)) as stream:
                yield stream.read_all()


@dataclass
class Counts:
    rows: int = 0
    no_key: int = 0
    # Rows of records that were erased, and how many of them are only like one
    blocked: int = 0
    alike: int = 0
    misfits: dict[str, int] = field(default_factory=dict)


def left_out(since: Since) -> tuple[int, int]:
    """What the last copy counted, for a copy that goes on from it."""
    before = since.model_dump(include={"blocked", "alike"})
    return before.get("blocked") or 0, before.get("alike") or 0


class _Stats:
    """How many values of one column are blank, how many are different, up to a limit, and the latest date up to
    today. One that is still to come, or is mistyped, says nothing about when rows stopped."""

    def __init__(self) -> None:
        self.blank = 0
        self.values: set[Any] = set()
        self.more = False
        self.last: date | None = None

    def add(self, column: pa.Array) -> None:
        self.blank += column.null_count
        if pa.types.is_date32(column.type):
            last = pc.max(column.filter(pc.less_equal(column, datetime.now(UTC).date()))).as_py()
            self.last = max(filter(None, (self.last, last)), default=None)
        if not self.more:
            self.values.update(pc.unique(column.drop_null()).to_pylist())
            if len(self.values) > COUNTED:
                self.values = set()
                self.more = True


class Copy:
    def __init__(
        self, columns: Sequence[ColumnPlan], key: str | None, scratch: IO[bytes], blocked: Blocked | None = None
    ) -> None:
        self.counts = Counts()
        self._block = Block(blocked) if blocked else None
        self._plans = [column for column in columns if column.keep]
        self._key = key if any(column.name == key for column in self._plans) else None
        self._scratch = _Scratch(scratch)
        self._held: list[tuple[pa.Table, np.ndarray]] = []
        self._size = 0
        self._stats = {p.name: _Stats() for p in self._plans}
        self.schema = pa.schema(
            [(p.name, pa.string() if p.name == self._key else TYPES.get(p.type, pa.string())) for p in self._plans]
        )

    def add(self, batch: pa.RecordBatch) -> None:
        self.put(self.typed(batch))

    def typed(self, batch: pa.RecordBatch) -> pa.Table:
        """Rows of text as they are kept, without those of anybody who was erased. Whatever does not fit is blank, and
        counted."""
        columns = []
        for plan, field_ in zip(self._plans, self.schema, strict=True):
            at = batch.schema.get_field_index(source_name(plan))
            if at < 0:
                # A name that only turns up in later rows
                columns.append(pa.nulls(batch.num_rows, field_.type))
                continue
            given = batch.column(at)
            made = trim(given) if plan.name == self._key else typed(given, plan)
            lost = made.null_count - given.null_count
            if lost:
                self.counts.misfits[plan.name] = self.counts.misfits.get(plan.name, 0) + lost
            columns.append(made)
        table = pa.Table.from_arrays(columns, schema=self.schema)
        if self._block is None:
            return table
        gone, alike = self._block.rows(table)
        self.counts.blocked += int(gone.sum())
        self.counts.alike += alike
        return table.filter(pa.array(~gone))

    def put(self, table: pa.Table) -> None:
        """Rows that have their types already."""
        for name, stats in self._stats.items():
            for chunk in table[name].chunks:
                stats.add(chunk)
        if self._key is not None:
            keys = one(table[self._key])
            self.counts.no_key += keys.null_count
            where = places(keys)
        else:
            # Nothing says which record a row is about, so rows are only shared out, the same way every time
            some = [pc.fill_null(c.cast(pa.string()), "") for c in table.columns[:3]]
            joined = pc.binary_join_element_wise(*some, "\0")
            where = places(one(joined))
        self.counts.rows += table.num_rows
        self._held.append((table, where))
        self._size += table.nbytes
        if self._size > HELD:
            for place, rows in self._split():
                self._scratch.put(place, rows)
            self._held = []
            self._size = 0

    def columns(self) -> list[dict[str, Any]]:
        """What the source page says about each column that was copied."""
        return [
            {
                "name": name,
                "blank": s.blank,
                "distinct": COUNTED if s.more else len(s.values),
                "more": s.more,
                "last": s.last,
            }
            for name, s in self._stats.items()
        ]

    def result(self, parts: list[dict[str, Any]], skipped: int, shortened: int) -> dict[str, Any]:
        """The whole answer, once the parts are written."""
        counts = self.counts
        return {
            "rows": counts.rows,
            "columns": self.columns(),
            "no_key": counts.no_key,
            "blocked": counts.blocked,
            "alike": counts.alike,
            "skipped": skipped,
            "shortened": shortened,
            "misfits": [{"column": name, "count": count} for name, count in counts.misfits.items()],
            "parts": parts,
        }

    def _split(self) -> Iterator[tuple[int, pa.Table]]:
        """What is in memory, one place at a time."""
        if not self._held:
            return
        where = np.concatenate([w for _, w in self._held])
        order = np.argsort(where, kind="stable")
        whole = pa.concat_tables([t for t, _ in self._held]).take(pa.array(order))
        ends = np.searchsorted(where[order], np.arange(MOST_PARTS + 1))
        for place in range(MOST_PARTS):
            if ends[place + 1] > ends[place]:
                yield place, whole.slice(int(ends[place]), int(ends[place + 1] - ends[place]))

    def finish(
        self, last: Sequence[str], passes: Sequence[FilePass], progress: Callable[[int], None] = lambda _: None
    ) -> list[dict[str, Any]]:
        parts = how_many(self.counts.rows, len(last))
        memory = dict(self._split())
        self._held = []
        out = []
        for part in range(parts):
            pieces: list[pa.Table] = []
            for place in range(part, MOST_PARTS, parts):
                pieces += self._scratch.take(place)
                if place in memory:
                    pieces.append(memory.pop(place))
            table = self._sorted(pa.concat_tables(pieces) if pieces else self.schema.empty_table())
            found = fingerprint(table)
            size = None
            if parts != len(last) or found != last[part]:
                size = send(passes[part], parquet(table, self._key))["size"]
            out.append({"rows": table.num_rows, "fingerprint": found, "size": size})
            progress(100 * (part + 1) // parts)
        return out

    def _sorted(self, table: pa.Table) -> pa.Table:
        """By record, and then by everything else, so that the order rows arrived in makes no difference."""
        if table.num_rows < 2 or not table.num_columns:
            return table
        names = [self._key] if self._key is not None else []
        names += [name for name in table.schema.names if name != self._key]
        return table.take(pc.sort_indices(table, sort_keys=[(name, "ascending") for name in names]))


def parquet(table: pa.Table, key: str | None, group: int = 0) -> Iterable[bytes]:
    held = io.BytesIO()
    pq.write_table(
        table,
        held,
        compression="zstd",
        row_group_size=group or ROWS_IN_GROUP,
        # Only the record is ever looked up by, and the first and last of long texts would fill the end of the file
        write_statistics=[key] if key is not None else False,
        store_schema=False,
    )
    held.seek(0)
    return iter(lambda: held.read(1024 * 1024), b"")
