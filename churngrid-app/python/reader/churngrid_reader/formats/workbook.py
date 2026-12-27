"""XLSX: a zip of XML. Read as a stream with Python's own parsers, so that a cell far from the others costs nothing."""

import re
import struct
import zipfile
import zlib
from collections import deque
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import BinaryIO
from xml.parsers import expat

from churngrid_reader.refusal import RefusedError, damaged
from churngrid_reader.table import CELL, Cells, Rows, number_text

TIMES = 200
UNPACKED = 4 * 1024**3
# Below this a small file full of repeats is ordinary, not a trap
SMALL = 5_000_000
PARTS = 10_000
# As far as a sheet can go
COLUMNS = 16_384
CHUNK = 256 * 1024
OLD_KIND = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
# What Python says when a zip or its contents are broken
BROKEN = (zipfile.BadZipFile, zlib.error, struct.error, EOFError, ValueError, OverflowError, NotImplementedError)

type Starts = Callable[[str, dict[str, str]], None]
type Ends = Callable[[str], None]


def unsafe() -> RefusedError:
    return RefusedError(
        "This workbook has unsafe content",
        "It declares outside content, which ordinary spreadsheets never do. It was not opened.",
    )


def trap() -> RefusedError:
    return RefusedError(
        "This workbook is not what it seems",
        "It unpacks to far more than the file itself, a common sign of a harmful file. It was not opened.",
    )


def old_kind() -> RefusedError:
    return RefusedError(
        "This workbook cannot be opened",
        "It is an older .xls file or is protected by a password. Save it again as .xlsx, without a password.",
    )


def macros() -> RefusedError:
    return RefusedError(
        "This workbook contains macros",
        "ChurnGrid never opens files that can run code. Save it as a plain .xlsx and add it again.",
    )


def _whole(text: str) -> bool:
    """A count or a place in a list. Nothing that would take long to turn into a number."""
    return text.isdecimal() and len(text) < 10


def _local(name: str) -> str:
    return name.rpartition(":")[2]


@dataclass(frozen=True)
class Sheet:
    name: str
    path: str
    hidden: bool


class Workbook:
    def __init__(self, file: BinaryIO, size: int) -> None:
        try:
            self._zip = zipfile.ZipFile(file)
        except BROKEN:
            raise damaged("workbook") from None
        self._check(size)
        self.texts: list[str] = []
        self.dates: list[bool] = []
        self._start = datetime(1899, 12, 30, tzinfo=UTC)
        self.sheets = self._sheets()

    def _check(self, size: int) -> None:
        """Uses only the list of contents, before anything is unpacked. Reading then stops at the sizes given there."""
        parts = self._zip.infolist()
        found = {part.filename.lower().lstrip("/") for part in parts}
        if any("vbaproject" in name or "macrosheets/" in name for name in found):
            raise macros()
        if len(parts) > PARTS or len(found) != len(parts):
            raise trap()
        if any(part.flag_bits & 1 for part in parts):
            raise old_kind()
        whole = 0
        for part in parts:
            whole += part.file_size
            if part.file_size > SMALL and part.file_size > TIMES * max(part.compress_size, 1):
                raise trap()
            if part.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise damaged("workbook")
        if whole > UNPACKED or (whole > SMALL and whole > TIMES * size):
            raise trap()
        if "xl/workbook.bin" in found:
            raise RefusedError("This workbook cannot be opened", "It is an .xlsb file. Save it again as .xlsx.")
        if "xl/workbook.xml" not in found:
            raise RefusedError("This is not a workbook", "It is a zip file with something else inside. Add a table.")

    def _walk(self, path: str, begin: Starts, end: Ends, text: Callable[[str], None] | None = None) -> Iterator[int]:
        """Gives control back after every piece, so rows can be handed on while the rest is still packed."""

        def refuse(*_: object) -> None:
            raise unsafe()

        parser = expat.ParserCreate()
        parser.buffer_text = True
        parser.StartDoctypeDeclHandler = refuse
        parser.EntityDeclHandler = refuse
        parser.StartElementHandler = begin
        parser.EndElementHandler = end
        parser.CharacterDataHandler = text
        try:
            with self._zip.open(path) as part:
                while chunk := part.read(CHUNK):
                    parser.Parse(chunk, False)
                    yield len(chunk)
                parser.Parse(b"", True)
        except (*BROKEN, expat.ExpatError):
            raise damaged("workbook") from None
        yield 0

    def _all(
        self, path: str, begin: Starts, end: Ends = lambda _: None, text: Callable[[str], None] | None = None
    ) -> None:
        if path in self._zip.NameToInfo:
            deque(self._walk(path, begin, end, text), maxlen=0)

    def _sheets(self) -> list[Sheet]:
        targets: dict[str, str] = {}
        found: list[tuple[str, str, bool]] = []
        formats: dict[str, str] = {}
        inside = False

        def types(_: str, attributes: dict[str, str]) -> None:
            if "macroenabled" in attributes.get("ContentType", "").lower():
                raise macros()

        def links(name: str, attributes: dict[str, str]) -> None:
            if _local(name) == "Relationship" and attributes.get("Type", "").endswith("/worksheet"):
                targets[attributes.get("Id", "")] = attributes.get("Target", "")

        def book(name: str, attributes: dict[str, str]) -> None:
            if _local(name) == "sheet":
                link = next((value for key, value in attributes.items() if _local(key) == "id" and ":" in key), "")
                found.append((attributes.get("name", ""), link, attributes.get("state", "visible") != "visible"))
            elif _local(name) == "workbookPr" and attributes.get("date1904") in ("1", "true"):
                self._start = datetime(1904, 1, 1, tzinfo=UTC)

        def styles(name: str, attributes: dict[str, str]) -> None:
            nonlocal inside
            kind = _local(name)
            if kind == "numFmt":
                formats[attributes.get("numFmtId", "")] = attributes.get("formatCode", "")
            elif kind == "cellXfs":
                inside = True
            elif kind == "xf" and inside:
                self.dates.append(_is_date(attributes.get("numFmtId", "0"), formats))

        def styles_end(name: str) -> None:
            nonlocal inside
            if _local(name) == "cellXfs":
                inside = False

        self._all("[Content_Types].xml", types)
        self._all("xl/_rels/workbook.xml.rels", links)
        self._all("xl/workbook.xml", book)
        self._all("xl/styles.xml", styles, styles_end)
        self._shared()
        out = []
        for name, link, hidden in found:
            target = targets.get(link)
            if target:
                path = target.lstrip("/") if target.startswith("/") else f"xl/{target.removeprefix('./')}"
                if path in self._zip.NameToInfo:
                    out.append(Sheet(name[:60] or "Sheet", path, hidden))
        return out

    def _shared(self) -> None:
        """The texts of the whole workbook are kept once, in a list that cells point into."""
        pieces: list[str] = []
        reading = aside = False

        def begin(name: str, _: dict[str, str]) -> None:
            nonlocal reading, aside
            kind = _local(name)
            if kind == "t":
                reading = not aside
            elif kind == "rPh":
                aside = True

        def end(name: str) -> None:
            nonlocal reading, aside
            kind = _local(name)
            if kind == "t":
                reading = False
            elif kind == "rPh":
                aside = False
            elif kind == "si":
                # One more than is kept, so that the shortening is noticed and counted
                self.texts.append("".join(pieces)[: CELL + 1])
                pieces.clear()

        self._all("xl/sharedStrings.xml", begin, end, lambda text: pieces.append(text) if reading else None)

    def size(self, sheet: Sheet) -> int:
        return self._zip.getinfo(sheet.path).file_size

    def rows(self, sheet: Sheet, moved: Callable[[int], None]) -> Rows:
        done: deque[tuple[int, Cells]] = deque()
        row: Cells = []
        pieces: list[str] = []
        number = column = 0
        kind = style = ""
        reading = False
        columns: dict[str, int] = {}

        def begin(name: str, attributes: dict[str, str]) -> None:
            nonlocal row, number, column, kind, style, reading
            name = _local(name)
            if name == "c":
                kind, style = attributes.get("t", ""), attributes.get("s", "")
                place = attributes.get("r")
                if place:
                    letters = place.rstrip("0123456789")
                    if letters not in columns:
                        columns[letters] = _column(letters)
                    column = columns[letters]
                else:
                    # One without an address comes after the one before it, even if that one was empty
                    column += 1
                    if column >= COLUMNS:
                        raise damaged("workbook")
            elif name == "v" or name == "t":
                reading = True
            elif name == "row":
                row = []
                column = -1
                number = int(attributes["r"]) if _whole(attributes.get("r", "")) else number + 1

        def end(name: str) -> None:
            nonlocal reading
            name = _local(name)
            if name == "v" or name == "t":
                reading = False
            elif name == "c":
                if pieces:
                    value = self._value("".join(pieces), kind, style)
                    pieces.clear()
                    if value is not None and column >= len(row):
                        row.extend([None] * (column - len(row)))
                        row.append(value)
                    elif value is not None:
                        row[column] = value
            elif name == "row" and row:
                done.append((number, row))

        def text(value: str) -> None:
            if reading:
                pieces.append(value)

        for size in self._walk(sheet.path, begin, end, text):
            moved(size)
            while done:
                yield done.popleft()

    def _value(self, raw: str, kind: str, style: str) -> str | None:
        if kind == "s":
            return self.texts[int(raw)] if _whole(raw) and int(raw) < len(self.texts) else None
        if kind in ("str", "inlineStr", "d"):
            return raw
        if kind == "b":
            return "Yes" if raw.strip() == "1" else "No"
        # What a formula shows when it has gone wrong is not a value
        if kind == "e":
            return None
        is_date = _whole(style) and int(style) < len(self.dates) and self.dates[int(style)]
        if not is_date and raw.isdecimal() and len(raw) <= 15:
            return raw
        try:
            value = float(raw)
        except ValueError:
            return None
        return self._date(value) if is_date else number_text(float(f"{value:.15g}"))

    def _date(self, value: float) -> str | None:
        if not 0 <= value < 2_958_466:
            return number_text(value)
        # The first two months of 1900 are a day out, because spreadsheets believe in the 29th of February 1900
        days = value + 1 if value < 60 and self._start.year == 1899 else value
        moment = self._start + timedelta(seconds=round(days * 86_400))
        if value < 1:
            return moment.strftime("%H:%M:%S")
        return moment.strftime(
            "%Y-%m-%d" if moment.hour == moment.minute == moment.second == 0 else "%Y-%m-%dT%H:%M:%S"
        )


def _column(letters: str) -> int:
    """A is 0 and XFD, the last there can be, is 16,383."""
    at = 0
    for letter in letters:
        if not "A" <= letter <= "Z":
            raise damaged("workbook")
        at = at * 26 + ord(letter) - 64
    if not 1 <= at <= COLUMNS:
        raise damaged("workbook")
    return at - 1


def _is_date(number: str, formats: dict[str, str]) -> bool:
    if number in formats:
        # Without the parts in quotation marks, square brackets and after a backslash, only the pattern is left
        shape = re.sub(r'"[^"]*"|\\.|\[[^\]]*\]|_.|\*.', "", formats[number].split(";")[0])
        return bool(re.search(r"[ymdhs]", shape, re.IGNORECASE)) and "general" not in shape.lower()
    return (
        number.isdecimal()
        and (14 <= int(number) <= 22 or 27 <= int(number) <= 36 or 45 <= int(number) <= 58)
        and int(number) not in (48, 49)
    )
