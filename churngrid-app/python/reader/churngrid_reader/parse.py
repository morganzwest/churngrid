"""The program that looks at a file nobody has checked. It is shut in before it reads the first byte.

`python -m churngrid_reader.parse <size> <memory> <seconds> <choices>` with the encrypted file as its input. What it
finds goes to its output as frames: a letter, a length and the contents. It never writes in words what a file holds.
"""

# Everything it will ever need is loaded here, because afterwards it cannot open a file
import base64
import encodings.ascii
import encodings.cp437
import encodings.cp1252
import encodings.latin_1
import encodings.utf_8_sig
import encodings.utf_16_be
import encodings.utf_16_le  # noqa: F401
import json
import os
import re
import struct
import sys
from typing import Any, BinaryIO

import pyarrow as pa
from churngrid_service.sealed import DamagedFileError, Sealed

from .formats import parquet, records, text, workbook
from .refusal import RefusedError, damaged
from .sandbox import close_down
from .table import Notes, from_grid

LARGEST = 5 * 1024**3
# How other kinds of file begin, and what to call them
OTHERS = (
    (b"%PDF", "a PDF"),
    (b"\x1f\x8b", "a compressed file"),
    (b"7z\xbc\xaf", "a compressed file"),
    (b"Rar!", "a compressed file"),
    (b"\x89PNG", "a picture"),
    (b"\xff\xd8\xff", "a picture"),
    (b"GIF8", "a picture"),
    (b"SQLite format 3", "a database"),
    (b"{\\rtf", "a document"),
)
WEB_PAGE = re.compile(rb"(\xef\xbb\xbf)?\s*<(!doctype|html|\?xml|table|head|meta)\b", re.IGNORECASE)


class Out:
    def __init__(self, to: BinaryIO, size: int) -> None:
        self._to = to
        self._size = max(size, 1)
        self._percent = 0

    def frame(self, kind: bytes, contents: bytes | memoryview) -> None:
        self._to.write(struct.pack(">cI", kind, len(contents)))
        self._to.write(contents)
        self._to.flush()

    def say(self, **what: Any) -> None:
        self.frame(b"J", json.dumps(what).encode())

    def batch(self, batch: pa.RecordBatch) -> None:
        sink = pa.BufferOutputStream()
        with pa.ipc.new_stream(sink, batch.schema) as stream:
            stream.write_batch(batch)
        self.frame(b"B", memoryview(sink.getvalue()))

    def percent(self, percent: int) -> None:
        if percent > self._percent and percent < 100:
            self._percent = percent
            self.say(percent=percent)

    def position(self, at: int) -> int:
        self.percent(100 * at // self._size)
        return at


def _end(out: Out, notes: Notes, **more: Any) -> None:
    out.say(end={**vars(notes), **more})


def parse(file: BinaryIO, size: int, choices: dict[str, Any], out: Out) -> None:
    """What a file is comes from what it holds, never from its name (FR-37)."""
    if size > LARGEST:
        raise RefusedError(
            "This file is larger than 5 GB", "Connect the database it comes from, or an S3 bucket, instead."
        )
    start = file.read(4096)
    if not start:
        raise RefusedError("This file is empty", "There is nothing in it to read.", empty=True)
    if start.startswith(workbook.OLD_KIND):
        raise workbook.old_kind()
    if start.startswith(b"PK"):
        return _workbook(file, size, choices, out)
    if start.startswith(b"PAR1"):
        out.say(kind="parquet")
        out.say(table=None)
        file.seek(0)
        return _end(out, parquet.read(file, out.batch, out.percent))
    for beginning, what in OTHERS:
        if start.startswith(beginning):
            raise RefusedError(f"This is {what}, not a table", "Add a CSV, XLSX, JSON or Parquet file.")
    if WEB_PAGE.match(start):
        raise RefusedError(
            "This is a web page, not a table", "Some programs give these the name .xls. Open it and save it as .xlsx."
        )
    encoding = text.look_through(file, choices.get("encoding"))
    said = {"encoding": encoding.name, "unread": encoding.unread}

    def position() -> int:
        return out.position(file.tell())

    beginning = text.open_text(file, encoding).read(1000)
    if records.LOOKS_LIKE.match(beginning):
        out.say(kind="json")
        out.say(table=None)
        return _end(out, records.read(file, encoding, out.batch, position), **said)
    mark = choices.get("separator") or text.separator(file, encoding)
    out.say(kind="csv")
    out.say(table=None)
    notes = from_grid(text.rows(file, encoding, mark), out.batch, position, choices.get("heading_row"))
    return _end(out, notes, separator=mark, **said)


def _workbook(file: BinaryIO, size: int, choices: dict[str, Any], out: Out) -> None:
    book = workbook.Workbook(file, size)
    out.say(kind="xlsx")
    read = 0
    whole = max(1, sum(book.size(sheet) for sheet in book.sheets))

    def moved(more: int) -> None:
        nonlocal read
        read += more
        out.percent(100 * read // whole)

    found, first = 0, None
    for sheet in book.sheets:
        if sheet.hidden:
            out.say(sheet=sheet.name, problem="It is hidden.")
            continue
        if choices.get("table") not in (None, sheet.name):
            continue
        if choices.get("first") and (found or first):
            out.say(sheet=sheet.name, problem="Only the first sheet is read.")
            continue
        out.say(table=sheet.name)
        try:
            notes = from_grid(book.rows(sheet, moved), out.batch, lambda: read, choices.get("heading_row"))
        except RefusedError as error:
            # One sheet of notes does not stop the others from being read
            if error.title in (workbook.unsafe().title, damaged("workbook").title):
                raise
            out.say(sheet=sheet.name, problem=error.title + ".")
            first = first or error
        else:
            _end(out, notes)
            found += 1
    wanted = choices.get("table")
    if not found and not first and wanted is not None:
        raise RefusedError(
            "A tab that is copied is no longer there",
            f"“{wanted}” was renamed, hidden or removed. Give it its old name back or show it again. Then try again.",
        )
    if not found:
        raise (
            first
            if first and (len(book.sheets) == 1 or choices.get("first") or wanted is not None)
            else RefusedError("No tables were found in this workbook", "A sheet needs headings with data under them.")
        )


def main() -> None:
    size, memory, seconds = (int(given) for given in sys.argv[1:4])
    choices = json.loads(sys.argv[4])
    key = base64.b64decode(os.environ.pop("CHURNGRID_FILE_KEY"))
    out = Out(os.fdopen(os.dup(1), "wb"), size)
    # Loads what is only loaded on first use, while that is still possible
    pa.set_cpu_count(1)
    parquet.warm_up()
    given = os.fdopen(0, "rb", buffering=0)
    out.say(shut_in=close_down(memory, seconds))
    try:
        file = Sealed(given, key, size)
        parse(file, size, choices, out)
        out.say(finished=True)
    except RefusedError as error:
        out.say(refused=[error.title, error.text], empty=error.empty)
    except DamagedFileError:
        # The file changed after ChurnGrid kept it, which is not the fault of whoever added it
        out.say(broken="DamagedFileError")
    except MemoryError:
        out.say(too_much=True)
    except Exception as error:
        at = error.__traceback__
        while at and at.tb_next:
            at = at.tb_next
        where = f"{os.path.basename(at.tb_frame.f_code.co_filename)}:{at.tb_lineno}" if at else "?"
        out.say(broken=f"{type(error).__name__} at {where}")


if __name__ == "__main__":
    main()
