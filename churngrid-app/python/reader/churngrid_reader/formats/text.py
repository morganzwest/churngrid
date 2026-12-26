"""CSV and TSV: the characters, the separator, and the rows."""

import codecs
import csv
import io
import re
from collections.abc import Iterable
from dataclasses import dataclass
from itertools import chain
from typing import BinaryIO

from churngrid_reader.refusal import RefusedError
from churngrid_reader.table import Rows

CHUNK = 1024 * 1024
LONGEST_LINE = 16 * CHUNK
# Far longer than any real cell. A quotation mark that is never closed gets here
LONGEST_VALUE = 1_000_000
SEPARATORS = ("\t", ";", "|", ",")
ENCODINGS = {"utf-8": "utf-8-sig", "utf-16-le": "utf-16-le", "utf-16-be": "utf-16-be", "windows-1252": "cp1252"}
NOT_IN_1252 = (b"\x81", b"\x8d", b"\x8f", b"\x90", b"\x9d")
TWO_BYTES_OR_MORE = re.compile(rb"[\xc2-\xdf][\x80-\xbf]|[\xe0-\xef][\x80-\xbf]{2}|[\xf0-\xf4][\x80-\xbf]{3}")
END = "\x00the end\x00"


@dataclass(frozen=True)
class Encoding:
    name: str
    # Characters that could not be read, and were replaced
    unread: int


class _Counter:
    def __init__(self) -> None:
        self.count = 0

    def __call__(self, error: UnicodeError) -> tuple[str, int]:
        assert isinstance(error, UnicodeDecodeError)  # noqa: S101
        self.count += 1
        return "\ufffd", error.end


def look_through(file: BinaryIO, chosen: str | None = None) -> Encoding:
    """Reads the whole file once, because one word near the end can settle how it was written."""
    file.seek(0)
    start = file.read(4096)
    sixteen = None
    if start.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        sixteen = "utf-16-le" if start.startswith(codecs.BOM_UTF16_LE) else "utf-16-be"
    elif not start.startswith(codecs.BOM_UTF8) and len(start) > 3:
        # Plain letters take two bytes there, and one of them is always zero
        evens, odds = start[::2].count(0) * 2 / len(start), start[1::2].count(0) * 2 / len(start)
        if max(evens, odds) > 0.3 and min(evens, odds) < 0.05:
            sixteen = "utf-16-le" if odds > evens else "utf-16-be"
    count = _Counter()
    codecs.register_error("churngrid", count)  # type: ignore[arg-type]
    decode = codecs.getincrementaldecoder(sixteen or "utf-8")("churngrid").decode
    file.seek(0)
    line = good = lost = 0
    while chunk := file.read(CHUNK):
        ends = max(chunk.rfind(b"\n"), chunk.rfind(b"\r"))
        line = len(chunk) - ends if ends >= 0 else line + len(chunk)
        if line > LONGEST_LINE:
            raise RefusedError("This is not a table", "One line goes on for more than 16 million characters.")
        if not sixteen:
            if b"\0" in chunk:
                raise RefusedError(
                    "This is not a text file",
                    "It holds data that a CSV file never has. Check that you picked the right file.",
                )
            if chunk.isascii() and not good and not count.count:
                continue
            good += len(TWO_BYTES_OR_MORE.findall(chunk))
            lost += sum(chunk.count(byte) for byte in NOT_IN_1252)
        decode(chunk)
    decode(b"", True)
    found = sixteen or ("utf-8" if count.count <= good else "windows-1252")
    name = chosen or found
    if name == found or name == "utf-8":
        return Encoding(name, lost if name == "windows-1252" else count.count)
    return Encoding(name, lost if name == "windows-1252" else 0)


class _Shared(io.RawIOBase):
    """Reads a file without closing it, so that it can be read again from the start."""

    def __init__(self, file: BinaryIO) -> None:
        file.seek(0)
        self._file = file

    def readable(self) -> bool:
        return True

    def readinto(self, into: bytearray) -> int:  # type: ignore[override]
        chunk = self._file.read(len(into))
        into[: len(chunk)] = chunk
        return len(chunk)


def open_text(file: BinaryIO, encoding: Encoding) -> io.TextIOWrapper:
    """From the start, without the mark that some files begin with."""

    def start() -> io.TextIOWrapper:
        whole = io.BufferedReader(_Shared(file), CHUNK)
        return io.TextIOWrapper(whole, ENCODINGS[encoding.name], errors="replace", newline="")

    stream = start()
    return stream if encoding.name.startswith("utf-16") and stream.read(1) == "\ufeff" else start()


def _said(sample: str) -> str | None:
    """Excel's own note, on a line above the headings, of which separator it used."""
    note = re.match(r'"?sep=([\t;|,])"?[\r\n]', sample, re.IGNORECASE)
    return note and note[1]


def separator(file: BinaryIO, encoding: Encoding) -> str:
    """The one that cuts the first rows into the same number of pieces most often."""
    sample = open_text(file, encoding).read(200_000)
    if said := _said(sample):
        return said
    lines = sample.splitlines(keepends=True)[:60]
    best, best_score = ",", 0.0
    for mark in SEPARATORS:
        try:
            widths = [len(row) for row in csv.reader(lines, delimiter=mark) if row]
        except csv.Error:
            continue
        # The last line of the sample may be cut short
        widths = widths[:-1] or widths
        usual = max(set(widths), key=lambda w: (widths.count(w), w), default=1)
        score = widths.count(usual) / len(widths) + min(usual, 50) / 1000 if usual > 1 else 0
        if score > best_score:
            best, best_score = mark, score
    return best


def _never_closed(line: int) -> RefusedError:
    return RefusedError(
        "A quotation mark is never closed",
        f"It starts on line {line:,}, so everything after it runs together. Fix that line and add the file again.",
    )


def _open_quote(lines: Iterable[str], start: int, mark: str) -> int | None:
    """The line with a quotation mark that is still open when the row that begins on line `start` should have ended."""
    opened: int | None = None
    beginning = True
    seen = 0
    for number, text in enumerate(lines, 1):
        if number < start:
            continue
        i = 0
        while i < len(text):
            c = text[i]
            if opened is not None:
                if c == '"' and text[i + 1 : i + 2] == '"':
                    i += 1
                elif c == '"':
                    opened = None
            elif c == '"' and beginning:
                opened = number
            beginning = opened is None and c == mark
            i += 1
        seen += len(text)
        if opened is None or seen > LONGEST_VALUE:
            break
    return opened


def rows(file: BinaryIO, encoding: Encoding, mark: str) -> Rows:
    csv.field_size_limit(LONGEST_VALUE)
    # An open quotation mark swallows the line added at the end, which is how one is noticed
    reader = csv.reader(chain(open_text(file, encoding), [END]), delimiter=mark)
    started = 1
    try:
        for number, row in enumerate(reader, 1):
            if row and row[-1].endswith(END):
                if row == [END]:
                    return
                break
            if number > 1 or not _said(f"{mark.join(row)}\n"):
                yield number, row  # type: ignore[misc]
            started = reader.line_num + 1
    except csv.Error:
        pass
    line = _open_quote(open_text(file, encoding), started, mark)
    if line is None:
        raise RefusedError(
            "One value is too long to read", f"It is on line {started:,} and has more than a million characters."
        )
    raise _never_closed(line)
