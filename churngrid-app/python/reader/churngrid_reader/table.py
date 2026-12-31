"""Turns rows from any kind of file into columns of text, one batch at a time. What each column means comes later."""

import json
import math
from array import array
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from decimal import Decimal
from itertools import chain, islice
from typing import Any

import pyarrow as pa
import pyarrow.compute as pc

from .refusal import RefusedError

COLUMNS = 200
CELL = 4_000
NAME = 60
CELLS_AT_ONCE = 400_000
BYTES_AT_ONCE = 32 * 1024 * 1024
HEADING_WITHIN = 8
EXAMPLES = 20

type Cells = list[str | None]
# Each row with its number in the file, counted from 1 as a spreadsheet does
type Rows = Iterator[tuple[int, Cells]]


@dataclass
class Notes:
    """What a person should know about how a table was read."""

    rows: int = 0
    heading_row: int | None = None
    skipped: int = 0
    # Row numbers of the first few that were left out
    skipped_rows: list[int] = field(default_factory=list)
    shortened: int = 0


type Give = Callable[[pa.RecordBatch], None]
# Under this name each batch says which rows of the file it holds, where some may be left out
NUMBERS = b"rows"


def number_text(value: float) -> str | None:
    """As a person would write it: no exponent, and no `.0` on the end of a whole number."""
    if not math.isfinite(value):
        return None
    if value == int(value) and abs(value) < 1e15:
        return str(int(value))
    text = repr(value)
    return format(Decimal(text), "f") if "e" in text else text


def text_of(value: Any) -> str | None:
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return number_text(value)
    if isinstance(value, dict | list):
        return json.dumps(value, ensure_ascii=False, default=str)
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


def printable(name: str) -> str:
    """What a table is called here."""
    return "".join(c if c.isprintable() else " " for c in name)[:200].strip()


def names(given: Iterable[str | None]) -> list[str]:
    """A name for every column, none of them twice."""
    out: list[str] = []
    taken: set[str] = set()
    for i, raw in enumerate(given):
        plain = " ".join("".join(c if c.isprintable() else " " for c in (raw or "")[:400]).split())[:NAME].strip()
        name = plain = plain or f"column_{i + 1}"
        again = 1
        while name in taken:
            again += 1
            name = f"{plain}_{again}"
        taken.add(name)
        out.append(name)
    return out


def too_wide(columns: int) -> RefusedError:
    return RefusedError(
        f"This table has {columns:,} columns",
        f"The limit is {COLUMNS}. Remove the ones you do not need and add it again.",
    )


def tidy(column: pa.Array, notes: Notes) -> pa.Array:
    """Blank is always null, and no cell is longer than the limit."""
    longest = pc.max(pc.utf8_length(column)).as_py()
    if longest is None:
        return column
    if pc.any(pc.match_substring(column, "\0")).as_py():
        column = pc.replace_substring(column, "\0", "")
    if longest > CELL:
        notes.shortened += pc.sum(pc.greater(pc.utf8_length(column), CELL)).as_py() or 0
        column = pc.utf8_slice_codeunits(column, 0, CELL)
    blank = pc.equal(pc.utf8_trim_whitespace(column), "")
    if pc.any(blank).as_py():
        column = pc.if_else(blank, pa.scalar(None, pa.string()), column)
    return column


def column_of(values: Iterable[str | None], notes: Notes) -> pa.Array:
    held = list(values)
    try:
        made = pa.array(held, pa.string())
    except UnicodeEncodeError:
        # Half of a character, which JSON can hold and nothing else can
        made = pa.array([v and v.encode("utf-8", "replace").decode() for v in held], pa.string())
    return tidy(made, notes)


def _filled(row: Cells) -> int:
    return sum(1 for v in row if v and not v.isspace())


def _width(row: Cells) -> int:
    """Up to the last cell that holds something."""
    return next((i + 1 for i in range(len(row) - 1, -1, -1) if row[i] and not row[i].isspace()), 0)  # type: ignore[union-attr]


def from_grid(rows: Rows, give: Give, position: Callable[[], int], heading_row: int | None = None) -> Notes:
    """For files where the names of the columns are themselves a row: finds it, then reads what is under it."""
    if heading_row:
        rows = ((number, row) for number, row in rows if number >= heading_row)
    kept = ((number, row) for number, row in rows if any(row) and (row[0] or _filled(row)) and _filled(row))
    first = list(islice(kept, HEADING_WITHIN + 2))
    if not first and heading_row:
        raise RefusedError(f"There is nothing from row {heading_row} on", "Check which row the headings are on.")
    if not first:
        raise RefusedError(
            "This file is empty", "There are no rows to read. Export it again and check it has headings.", empty=True
        )
    at = 0
    # Titles and dates above a table fill fewer cells than the table does
    while not heading_row and at < min(HEADING_WITHIN, len(first) - 1):
        below = sorted(_width(row) for _, row in first[at + 1 :])
        usual = below[len(below) // 2]
        if _filled(first[at][1]) >= max(min(2, usual), usual * 0.6):
            break
        at += 1
    heading, under = first[at], first[at + 1 :]
    if not under:
        raise RefusedError(
            "There are no rows under the headings",
            "ChurnGrid needs one heading row and at least one row of data.",
            empty=True,
        )
    # A column with no name still counts if anything is in it near the top
    width = _width(heading[1])
    wider = [_width(row) for _, row in under]
    if min(wider) > width and min(wider) == max(wider) and len(heading[1]) >= min(wider):
        width = min(wider)
    if width > COLUMNS:
        raise too_wide(width)
    columns = names([*heading[1][:width], *[None] * (width - len(heading[1]))])
    notes = Notes(heading_row=heading[0])
    most = max(1, min(20_000, CELLS_AT_ONCE // width))
    held: list[Cells] = []
    numbers = array("q")
    since = position()

    def flush() -> None:
        nonlocal since
        if held:
            made = pa.record_batch([column_of(cells, notes) for cells in zip(*held, strict=True)], names=columns)
            give(made.replace_schema_metadata({NUMBERS: numbers.tobytes()}))
            notes.rows += len(held)
            held.clear()
            del numbers[:]
        since = position()

    for number, row in chain(under, rows):
        size = len(row)
        if size > width:
            if _filled(row[width:]):
                notes.skipped += 1
                if len(notes.skipped_rows) < EXAMPLES:
                    notes.skipped_rows.append(number)
                continue
            row = row[:width]
        elif size < width:
            row = [*row, *[None] * (width - size)]
        if not row[0] and not _filled(row):
            continue
        held.append(row)
        numbers.append(number)
        if len(held) >= most or (len(held) % 64 == 0 and position() - since > BYTES_AT_ONCE):
            flush()
    flush()
    if not notes.rows:
        raise RefusedError(
            "No row could be read",
            "Every row has more values than there are headings. Give every column a heading and add it again.",
        )
    return notes


def from_records(records: Iterator[dict[str, Any]], give: Give, position: Callable[[], int]) -> Notes:
    """For files where every row names its own values. A name may appear for the first time on any row."""
    known: dict[str, None] = {}
    notes = Notes()
    held: list[dict[str, Any]] = []
    since = position()

    def flush() -> None:
        nonlocal since
        if held:
            columns = names(known)
            arrays = [column_of((text_of(record.get(key)) for record in held), notes) for key in known]
            give(pa.record_batch(arrays, names=columns))
            notes.rows += len(held)
            held.clear()
        since = position()

    for record in records:
        if not record:
            continue
        if not known.keys() >= record.keys():
            known.update(dict.fromkeys(record))
            if len(known) > COLUMNS:
                raise too_wide(len(known))
        held.append(record)
        if (
            len(held) * len(known) >= CELLS_AT_ONCE
            or len(held) >= 20_000
            or (len(held) % 64 == 0 and position() - since > BYTES_AT_ONCE)
        ):
            flush()
    flush()
    if not notes.rows:
        raise RefusedError("No records were found", "Each line must be one record with named values.", empty=True)
    return notes
