"""Files made to break, trick or exhaust the reader. Each is refused in words, and none is quoted (6.2, SEC-23)."""

import io
import json
import random
import struct
import subprocess
import sys
import zipfile
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from files import MAIN, Read, sheet, workbook

from churngrid_reader.reading import ReaderFaultError
from churngrid_reader.refusal import RefusedError

TABLE = sheet([["id", "name"], [1, "a"], [2, "b"]])
GOOD_XLSX = workbook({"Clients": TABLE})


def parquet(columns: int = 3, rows: int = 50) -> bytes:
    held = io.BytesIO()
    pq.write_table(pa.table({f"c{i}": [f"v{j}" for j in range(rows)] for i in range(columns)}), held)
    return held.getvalue()


def bomb() -> bytes:
    return workbook({"Clients": TABLE.replace("</worksheet>", " " * 60_000_000 + "</worksheet>")})


def bomb_beside_a_picture() -> bytes:
    """Taken as a whole it looks ordinary."""
    big = TABLE.replace("</worksheet>", " " * 60_000_000 + "</worksheet>")
    return workbook({"Clients": big}, {"xl/media/a.png": random.randbytes(1_000_000)})


def many_small_bombs() -> bytes:
    """No part is large, but all of them together are."""
    return workbook({"Clients": TABLE}, {f"xl/media/{i}.xml": " " * 4_900_000 for i in range(30)})


def lying_about_its_size() -> bytes:
    """Says it unpacks to a little, and holds a lot."""
    made = bytearray(bomb())
    at = made.index(b"PK\x01\x02")
    while at >= 0:
        if struct.unpack_from("<I", made, at + 24)[0] > 1_000_000:
            struct.pack_into("<I", made, at + 24, 900)
        at = made.find(b"PK\x01\x02", at + 4)
    return bytes(made)


def same_name_twice() -> bytes:
    held = io.BytesIO(GOOD_XLSX)
    with pytest.warns(UserWarning), zipfile.ZipFile(held, "a") as made:
        made.writestr("xl/workbook.xml", "<workbook/>")
    return held.getvalue()


def password() -> bytes:
    made = bytearray(GOOD_XLSX)
    at = made.index(b"PK\x01\x02")
    made[at + 8] |= 1
    return bytes(made)


ENTITY = '<!DOCTYPE x [<!ENTITY a "ha"><!ENTITY b "&a;&a;&a;">]>'
CASES: dict[str, tuple[Callable[[], bytes], str, str]] = {
    "zip bomb": (bomb, "This workbook is not what it seems", "common sign of a harmful file"),
    "a bomb beside a picture": (bomb_beside_a_picture, "This workbook is not what it seems", "harmful"),
    "many small bombs": (many_small_bombs, "This workbook is not what it seems", "harmful"),
    "a size that lies": (lying_about_its_size, "This workbook is damaged", "Export it again"),
    "the same part twice": (same_name_twice, "This workbook is not what it seems", "harmful"),
    "macros": (
        lambda: workbook({"C": TABLE}, {"xl/vbaProject.bin": b"x"}),
        "This workbook contains macros",
        "ChurnGrid never opens files that can run code",
    ),
    "macros under another name": (
        lambda: workbook(
            {"C": TABLE}, {"[Content_Types].xml": '<T><O ContentType="x.sheet.macroEnabled.main+xml"/></T>'}
        ),
        "This workbook contains macros",
        "never opens",
    ),
    "old macro sheets": (
        lambda: workbook({"C": TABLE}, {"xl/macrosheets/sheet1.xml": "<x/>"}),
        "This workbook contains macros",
        "never opens",
    ),
    "entities in a sheet": (
        lambda: workbook({"C": f'<?xml version="1.0"?>{ENTITY}{TABLE}'}),
        "This workbook has unsafe content",
        "not opened",
    ),
    "entities in the texts": (
        lambda: workbook({"C": TABLE}, {"xl/sharedStrings.xml": f"{ENTITY}<sst><si><t>&b;</t></si></sst>"}),
        "This workbook has unsafe content",
        "not opened",
    ),
    "entities written another way": (
        lambda: workbook(
            {"C": TABLE}, {"xl/styles.xml": f'<?xml version="1.0" encoding="utf-16"?>{ENTITY}<s/>'.encode("utf-16")}
        ),
        "This workbook has unsafe content",
        "not opened",
    ),
    "outside file": (
        lambda: workbook({"C": f'<!DOCTYPE x SYSTEM "file:///etc/passwd">{TABLE}'}),
        "This workbook has unsafe content",
        "not opened",
    ),
    "old xls": (
        lambda: b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + bytes(5000),
        "This workbook cannot be opened",
        "as .xlsx",
    ),
    "password": (password, "This workbook cannot be opened", "without a password"),
    "xlsb": (lambda: workbook({"C": TABLE}, {"xl/workbook.bin": b"x"}), "This workbook cannot be opened", "as .xlsx"),
    "cut short": (lambda: GOOD_XLSX[: len(GOOD_XLSX) // 2], "This workbook is damaged", "Export it again"),
    "not a workbook": (lambda: _zip({"readme.txt": "x"}), "This is not a workbook", "something else"),
    "never closed": (
        lambda: b'id,name\nC-1,"Aldermere\nC-2,Brightwick\n',
        "A quotation mark is never closed",
        "It starts on line 2,",
    ),
    "never closed, after lines inside a cell": (
        lambda: b'id,a,b\n1,"x\ny\nz",ok\n2,"two\nlines","open\n3,b,c\n' + b"4,d,e\n" * 300_000,
        "A quotation mark is never closed",
        "It starts on line 6,",
    ),
    "never closed on the last line": (lambda: b'id,a\n1,b\n2,"', "A quotation mark is never closed", "line 3,"),
    "too many columns": (
        lambda: ",".join(f"c{i}" for i in range(201)).encode() + b"\n" + b"1," * 200 + b"1\n",
        "This table has 201 columns",
        "The limit is 200",
    ),
    "too many columns in parquet": (lambda: parquet(201, 1), "This table has 201 columns", "The limit is 200"),
    "too many columns in json": (
        lambda: b"\n".join(json.dumps({f"k{i}": 1}).encode() for i in range(300)),
        "This table has 201 columns",
        "The limit is 200",
    ),
    "one endless line": (lambda: b"a" * 40_000_000, "This is not a table", "16 million"),
    "one endless value": (lambda: b"id,a\n1," + b"x" * 2_000_000 + b"\n", "One value is too long to read", "line 2 "),
    "not text": (lambda: b"id,name\n1,a\0b\n", "This is not a text file", "right file"),
    "a pdf called csv": (lambda: b"%PDF-1.7\n1 0 obj", "This is a PDF, not a table", "Add a CSV"),
    "a web page called xls": (lambda: b"\r\n<html><table><tr>", "This is a web page, not a table", ".xlsx"),
    "only headings": (lambda: b"id,name\n\n", "There are no rows under the headings", "one row"),
    "only blank lines": (lambda: b"\n  \n,,\n", "This file is empty", "no rows"),
    "every row too long": (lambda: b"id,name\n" + b"1,2,3\n" + b"1,2,3,4\n", "No row could be read", "a heading"),
    "very deep json": (
        lambda: b'{"a":' + b"[" * 200_000 + b"]" * 200_000 + b"}",
        "Line 1 is not a valid record",
        "JSON",
    ),
    "a number with a million digits": (
        lambda: b'{"a":' + b"9" * 1_000_000 + b"}",
        "Line 1 is not a valid record",
        "JSON",
    ),
    "broken json": (lambda: b'{"a": 1}\n{"a": \n', "Line 2 is not a valid record", "JSON"),
    "list never closed": (lambda: b'[{"a": 1}, {"a": 2}', "The list of records is never closed", "too soon"),
    "list of numbers": (lambda: b'[{"a": 1}, 5]', "Record 2 is not a valid record", "JSON"),
    "cut short parquet": (lambda: parquet()[:-20], "This file is damaged", "Export it again"),
}


def _zip(parts: dict[str, str]) -> bytes:
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w") as made:
        for name, body in parts.items():
            made.writestr(name, body)
    return held.getvalue()


@pytest.mark.parametrize("case", CASES)
def test_is_refused_in_words(case: str) -> None:
    make, title, text = CASES[case]
    with pytest.raises(RefusedError) as refused:
        Read(make())
    assert refused.value.title == title
    assert text in refused.value.text


def test_a_file_over_the_limit_is_refused_before_it_is_read() -> None:
    from churngrid_reader.parse import LARGEST, Out, parse

    with pytest.raises(RefusedError, match="larger than 5 GB") as refused:
        parse(io.BytesIO(b"id\n1\n"), LARGEST + 1, {}, Out(io.BytesIO(), 1))
    assert "database" in refused.value.text and "S3" in refused.value.text


def test_a_doctype_inside_a_cell_is_only_text() -> None:
    assert Read(workbook({"C": sheet([["id", "a"], [1, "<!DOCTYPE x>"]])})).rows[0]["a"] == "<!DOCTYPE x>"


def test_a_workbook_is_read_whatever_its_parts_are_called() -> None:
    plain = TABLE.replace(f'xmlns="{MAIN}"', f'xmlns:x="{MAIN}"')
    named = plain
    for tag in ("worksheet", "sheetData", "row", "c", "v", "is", "t"):
        for before, after in ((f"<{tag}>", f"<x:{tag}>"), (f"<{tag} ", f"<x:{tag} "), (f"</{tag}>", f"</x:{tag}>")):
            named = named.replace(before, after)
    assert Read(workbook({"C": named})).rows == Read(GOOD_XLSX).rows


SEEDS = {
    "xlsx": GOOD_XLSX,
    "parquet": parquet(),
    "csv": b'id,name,note\n1,"a ""b""",x\n2,b,"y\nz"\n' * 5,
    "json": b'[{"a": 1, "b": "\\u00e9"}, {"a": null, "c": [1, {"d": 2}]}]',
    "utf-16": 'id,name\n1,"Zoë"\n2,b\n'.encode("utf-16"),
}


@pytest.mark.parametrize("kind", SEEDS)
def test_damage_of_any_kind_ends_in_a_table_or_a_refusal(kind: str) -> None:
    """Inside one process, to try many. The same code runs shut in when it matters."""
    from churngrid_reader.parse import Out, parse

    chance = random.Random(f"churngrid {kind}")
    ended = {"read": 0, "refused": 0}
    for _ in range(400):
        damaged = bytearray(SEEDS[kind])
        for _ in range(chance.randint(1, 6)):
            at = chance.randrange(len(damaged))
            match chance.randrange(4):
                case 0:
                    damaged[at] = chance.randrange(256)
                case 1:
                    del damaged[at : at + chance.randint(1, 40)]
                case 2:
                    damaged[at:at] = chance.randbytes(chance.randint(1, 20))
                case _:
                    damaged[at:at] = damaged[at : at + 60]
            if not damaged:
                damaged = bytearray(b"x")
        contents = bytes(damaged)
        try:
            parse(io.BytesIO(contents), len(contents), {}, Out(io.BytesIO(), len(contents)))
            ended["read"] += 1
        except RefusedError as error:
            ended["refused"] += 1
            assert len(error.title) < 90 and len(error.text) < 200
        except MemoryError:
            ended["refused"] += 1
    assert ended["refused"] > 20


@pytest.mark.skipif(sys.platform != "linux", reason="only Linux can limit a program's memory")
def test_a_file_that_needs_too_much_memory_is_refused() -> None:
    texts = "".join(f"<si><t>{random.randbytes(1900).hex()}</t></si>" for _ in range(60_000))
    made = workbook({"C": TABLE}, {"xl/sharedStrings.xml": f"<sst>{texts}</sst>"})
    with pytest.raises(RefusedError, match="too much memory"):
        Read(made, memory=300 * 1024**2)


def test_a_file_that_takes_too_long_is_refused() -> None:
    with pytest.raises(RefusedError, match="too much memory or time"):
        Read(b"id,name\n" + b"1,Aldermere\n" * 3_000_000, seconds=1)


def test_nothing_the_program_says_is_believed_without_checking(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    """If a file ever took over the program that reads it, this is all it could do."""
    from churngrid_reader import reading

    real = subprocess.Popen

    def start(program: Path, _: list[str], **how: Any) -> subprocess.Popen[bytes]:
        return real([sys.executable, str(program)], **how)

    stream = io.BytesIO()
    with pa.ipc.new_stream(stream, pa.schema([("a", pa.int64())])) as out:
        out.write_batch(pa.record_batch([pa.array([1])], names=["a"]))
    batch = stream.getvalue()
    shut = json.dumps({"shut_in": True}).encode()
    table = json.dumps({"table": None}).encode()

    def frame(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">cI", kind, len(body)) + body

    for said in (
        frame(b"J", shut) + frame(b"B", batch),
        frame(b"J", shut) + frame(b"J", table) + frame(b"B", batch),
        frame(b"J", shut) + frame(b"J", table) + frame(b"B", b"rubbish"),
        frame(b"J", shut) + frame(b"J", b'{"table": 1, "and": 2}'),
        struct.pack(">cI", b"B", 4_000_000_000),
    ):
        program = tmp_path / "churngrid_reader_fake.py"
        program.write_text(f"import sys\nsys.stdout.buffer.write({said!r})\n")
        with monkeypatch.context() as patch:
            patch.setattr(reading.subprocess, "Popen", partial(start, program))
            with pytest.raises(ReaderFaultError):
                Read(b"id\n1\n")


def test_the_program_that_opens_files_loads_nothing_it_does_not_need() -> None:
    """Not the messages, nor the way to storage. (On Linux Arrow loads `ssl` by itself, for its own way to storage.)"""
    ask = "import sys, churngrid_reader.parse; print(*sys.modules)"
    loaded = subprocess.run([sys.executable, "-c", ask], capture_output=True, text=True, check=True).stdout.split()
    for unwanted in ("churngrid_contract", "pydantic", "churngrid_service.files", "http.client", "urllib.request"):
        assert unwanted not in loaded
