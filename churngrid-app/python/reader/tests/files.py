"""Files to read, some of them hostile. All made here, so nothing harmful is kept in the repository."""

import base64
import io
import os
import tempfile
import zipfile
from collections.abc import Iterable
from typing import Any
from xml.sax.saxutils import escape

import pyarrow as pa
from churngrid_service.sealed import MAGIC, encrypt

from churngrid_reader.reading import Whole, read

KEY = os.urandom(32)
START = MAGIC + os.urandom(36)
MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
LINKS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


class Read:
    """Everything that came out of one file."""

    def __init__(self, contents: bytes | Iterable[bytes], size: int | None = None, **options: Any) -> None:
        self.whole = Whole()
        self.progress: list[int] = []
        self.tables: dict[str | None, pa.Table] = {}
        self.notes: dict[str | None, dict[str, Any]] = {}
        pieces = [contents] if isinstance(contents, bytes) else contents
        with tempfile.TemporaryFile() as file:
            for piece in encrypt(pieces, KEY, START):
                file.write(piece)
            batches: dict[str | None, list[pa.RecordBatch]] = {}
            given = size if size is not None else len(contents)  # type: ignore[arg-type]
            key = base64.b64encode(KEY).decode()
            for found, batch in read(file, key, given, progress=self.progress.append, whole=self.whole, **options):
                batches.setdefault(found.name, []).append(batch)
                self.notes[found.name] = found.notes
        for name, held in batches.items():
            self.tables[name] = pa.concat_tables([pa.Table.from_batches([b]) for b in held], promote_options="default")

    @property
    def rows(self) -> list[dict[str, str | None]]:
        (only,) = self.tables.values()
        return only.to_pylist()

    @property
    def note(self) -> dict[str, Any]:
        (only,) = self.notes.values()
        return only


def cell(place: str, value: Any, style: int | None = None) -> str:
    look = f' s="{style}"' if style is not None else ""
    if isinstance(value, bool):
        return f'<c r="{place}" t="b"{look}><v>{int(value)}</v></c>'
    if isinstance(value, int | float):
        return f'<c r="{place}"{look}><v>{value}</v></c>'
    return f'<c r="{place}" t="inlineStr"{look}><is><t>{escape(str(value))}</t></is></c>'


def sheet(rows: Iterable[Iterable[Any]]) -> str:
    out = []
    for number, row in enumerate(rows, 1):
        cells = (cell(f"{chr(65 + i)}{number}", value) for i, value in enumerate(row) if value is not None)
        out.append(f'<row r="{number}">{"".join(cells)}</row>')
    return f'<worksheet xmlns="{MAIN}"><sheetData>{"".join(out)}</sheetData></worksheet>'


def workbook(
    sheets: dict[str, str],
    extra: dict[str, str | bytes] | None = None,
    styles: str = "",
    book: str = "",
    states: str = "",
) -> bytes:
    held = io.BytesIO()
    names = "".join(
        f'<sheet name="{escape(name)}" sheetId="{i}" r:id="rId{i}"{states if i == 2 else ""}/>'
        for i, name in enumerate(sheets, 1)
    )
    links = "".join(
        f'<Relationship Id="rId{i}" Type="{LINKS}/worksheet" Target="worksheets/sheet{i}.xml"/>'
        for i in range(1, len(sheets) + 1)
    )
    with zipfile.ZipFile(held, "w", zipfile.ZIP_DEFLATED) as made:
        parts: dict[str, str | bytes] = {
            "[Content_Types].xml": '<Types xmlns="x"><Override PartName="/xl/workbook.xml" ContentType="sheet.main"/></Types>',
            "xl/workbook.xml": f'<workbook xmlns="{MAIN}" xmlns:r="{LINKS}">{book}<sheets>{names}</sheets></workbook>',
            "xl/_rels/workbook.xml.rels": f"<Relationships>{links}</Relationships>",
            "xl/styles.xml": f'<styleSheet xmlns="{MAIN}">{styles}</styleSheet>',
            **{f"xl/worksheets/sheet{i}.xml": body for i, body in enumerate(sheets.values(), 1)},
            **(extra or {}),
        }
        for name, body in parts.items():
            made.writestr(name, body)
    return held.getvalue()
