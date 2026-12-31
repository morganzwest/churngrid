"""What ordinary and untidy files turn into."""

import datetime as dt
import io
import json
from decimal import Decimal

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from files import MAIN, Read, cell, sheet, workbook

from churngrid_reader.refusal import RefusedError

PLAIN = "client_id,client_name,fee\nC-1,Aldermere Dental,1200\nC-2,Brightwick Legal,\n"


def test_reads_an_ordinary_csv() -> None:
    got = Read(PLAIN.encode())
    assert got.rows == [
        {"client_id": "C-1", "client_name": "Aldermere Dental", "fee": "1200"},
        {"client_id": "C-2", "client_name": "Brightwick Legal", "fee": None},
    ]
    assert got.whole.kind == "csv"
    assert got.note == {
        "rows": 2,
        "heading_row": 1,
        "skipped": 0,
        "skipped_rows": [],
        "shortened": 0,
        "separator": ",",
        "encoding": "utf-8",
        "unread": 0,
    }


@pytest.mark.parametrize("mark", [",", ";", "\t", "|"])
def test_finds_the_separator(mark: str) -> None:
    text = f"name{mark}note\n" + "".join(f'Firm {i}{mark}"a{mark}b; c, d"\n' for i in range(20))
    got = Read(text.encode())
    assert got.note["separator"] == mark
    assert got.rows[3] == {"name": "Firm 3", "note": f"a{mark}b; c, d"}


def test_decimal_commas_do_not_hide_the_separator() -> None:
    assert Read(b"fee;hours\n1,5;2,5\n3,5;4,5\n").rows[0] == {"fee": "1,5", "hours": "2,5"}


def test_obeys_excels_own_note_about_the_separator() -> None:
    assert Read(b"sep=;\r\na,x;b\r\n1;2\r\n").rows == [{"a,x": "1", "b": "2"}]


def test_a_person_can_correct_what_was_guessed() -> None:
    text = b"Clients,at,June\nid;name\n1;x\n2;y\n"
    assert Read(text, choices={"separator": ";", "heading_row": 2}).rows == [
        {"id": "1", "name": "x"},
        {"id": "2", "name": "y"},
    ]


@pytest.mark.parametrize(
    ("contents", "encoding"),
    [
        ("nom,ville\nCafé Zoë,Łódź\n".encode(), "utf-8"),
        ("nom,ville\nCafé Zoë,Łódź\n".encode("utf-8-sig"), "utf-8"),
        ("nom,ville\nCafé Zoë,Łódź\n".encode("utf-16"), "utf-16-le"),
        ("nom,ville\nCafé Zoë,Łódź\n".encode("utf-16-le"), "utf-16-le"),
        (b"\xfe\xff" + "nom,ville\nCafé Zoë,Łódź\n".encode("utf-16-be"), "utf-16-be"),
        ("nom,ville\nCafé Zoë,Łódź\n".encode("utf-16-be"), "utf-16-be"),
    ],
)
def test_recognises_how_text_was_written(contents: bytes, encoding: str) -> None:
    got = Read(contents)
    assert got.rows == [{"nom": "Café Zoë", "ville": "Łódź"}]
    assert (got.note["encoding"], got.note["unread"]) == (encoding, 0)


def test_one_accent_at_the_very_end_settles_the_encoding() -> None:
    text = "name,fee\n" + "Plain Firm,£\n" * 0 + "Plain Firm,10\n" * 200_000 + "Café “Zoë”,€5\n"
    got = Read(text.encode("cp1252"))
    assert got.note["encoding"] == "windows-1252"
    assert got.rows[-1] == {"name": "Café “Zoë”", "fee": "€5"}


def test_says_when_characters_could_not_be_read() -> None:
    broken = "name,town\nCafé,Zürich\nÉlan,Málaga\n".encode() + b"Bad \xff firm,Leeds\n"
    got = Read(broken)
    assert (got.note["encoding"], got.note["unread"]) == ("utf-8", 1)
    assert got.rows[2]["name"] == "Bad \ufffd firm"


def test_finds_the_headings_under_a_title() -> None:
    got = Read(b"Client report\n\nPrinted 3 June,,\nid,name,fee\n1,Aldermere,10\n2,Brightwick,20\n")
    assert got.note["heading_row"] == 4
    assert got.rows[0] == {"id": "1", "name": "Aldermere", "fee": "10"}


def test_every_column_has_its_own_name() -> None:
    got = Read(b"id,id,,id_2,  spaced   out  ,\n1,2,3,4,5,\n")
    assert got.tables[None].column_names == ["id", "id_2", "column_3", "id_2_2", "spaced out"]


def test_rows_with_too_many_values_are_left_out_and_counted() -> None:
    rows = "".join(f"{i},a\n" if i % 10 else f"{i},a,b\n" for i in range(1, 501))
    got = Read(f"id,name\n{rows}".encode())
    assert (got.note["rows"], got.note["skipped"]) == (450, 50)
    # The numbers a spreadsheet would show
    assert got.note["skipped_rows"][:3] == [11, 21, 31]
    assert len(got.note["skipped_rows"]) == 20
    # Trailing separators hold nothing, so they are no reason to lose a row
    assert Read(b"id,name\n1,a,,\n2\n").rows == [{"id": "1", "name": "a"}, {"id": "2", "name": None}]


def test_long_cells_are_shortened_and_counted() -> None:
    got = Read(f"id,note\n1,{'é' * 5000}\n2,{'x' * 4000}\n".encode())
    assert [len(row["note"] or "") for row in got.rows] == [4000, 4000]
    assert got.note["shortened"] == 1


def test_formulas_stay_as_text() -> None:
    text = "id,a\n1,=1+1\n2,+44 20\n3,-5\n4,@SUM(A1)\n"
    assert [row["a"] for row in Read(text.encode()).rows] == ["=1+1", "+44 20", "-5", "@SUM(A1)"]


def test_line_ends_of_every_kind_and_inside_cells() -> None:
    assert Read(b'id,note\r\n1,"two\r\nlines"\r\n2,b').rows == [
        {"id": "1", "note": "two\r\nlines"},
        {"id": "2", "note": "b"},
    ]
    assert Read(b"id,note\r1,a\r2,b\r").rows == [{"id": "1", "note": "a"}, {"id": "2", "note": "b"}]


def test_reads_json_lines_with_names_that_appear_later() -> None:
    records = [{"id": i, "ok": True} for i in range(30_000)] + [{"id": 1.0, "late": {"a": [1]}, "x": None, "big": 1e22}]
    got = Read("\n".join(json.dumps(r) for r in records).encode())
    assert got.whole.kind == "json"
    assert got.note["rows"] == 30_001
    assert got.rows[0] == {"id": "0", "ok": "Yes", "late": None, "x": None, "big": None}
    assert got.rows[-1] == {"id": "1", "ok": None, "late": '{"a": [1]}', "x": None, "big": "1" + "0" * 22}


def test_reads_a_list_of_records_longer_than_one_piece() -> None:
    records = [{"id": i, "note": "é" * (i % 7000)} for i in range(400)]
    got = Read(json.dumps(records, indent=1).encode())
    assert [row["id"] for row in got.rows] == [str(i) for i in range(400)]
    assert got.rows[399]["note"] == "é" * 399


def test_odd_values_in_json() -> None:
    text = '{"a": NaN, "b": "\\ud800x", "c": "nul\\u0000l", "d": -0.1}\n\n{"a": false}\n'
    assert Read(text.encode()).rows == [
        {"a": None, "b": "?x", "c": "null", "d": "-0.1"},
        {"a": "No", "b": None, "c": None, "d": None},
    ]


def test_reads_a_workbook() -> None:
    styles = (
        '<numFmts><numFmt numFmtId="170" formatCode="dd\\-mmm\\-yy"/><numFmt numFmtId="171" formatCode="0.0 &quot;days&quot;"/></numFmts>'
        '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>'
        '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="22"/></cellXfs>'
    )
    row = [
        cell("A2", "00123"),
        cell("B2", 45292, 1),
        cell("C2", 45292.5, 4),
        cell("D2", 0.1 + 0.2, 3),
        cell("E2", True),
        '<c r="F2" t="s"><v>1</v></c>',
        '<c r="G2" t="str"><f>A1&amp;"x"</f><v>=saved</v></c>',
        '<c r="H2" t="e"><v>#N/A</v></c>',
        cell("I2", 1e21),
        cell("J2", 45292, 2),
    ]
    heads = "".join(cell(f"{c}1", c.lower()) for c in "ABCDEFGHIJ")
    body = f'<worksheet xmlns="{MAIN}"><sheetData><row r="1">{heads}</row><row r="2">{"".join(row)}</row></sheetData></worksheet>'
    shared = f'<sst xmlns="{MAIN}"><si><t>no</t></si><si><r><t>Rich </t></r><r><t>text</t></r><rPh><t>aside</t></rPh></si></sst>'
    got = Read(workbook({"Clients": body}, {"xl/sharedStrings.xml": shared}, styles))
    assert got.rows == [
        {
            "a": "00123",
            "b": "2024-01-01",
            "c": "2024-01-01T12:00:00",
            "d": "0.3",
            "e": "Yes",
            "f": "Rich text",
            "g": "=saved",
            "h": None,
            "i": "1" + "0" * 21,
            "j": "2024-01-01",
        }
    ]


def test_an_empty_cell_without_an_address_still_takes_its_place() -> None:
    def row(*values: str) -> str:
        return f"<row>{''.join(f'<c t="str"><v>{v}</v></c>' if v else '<c/>' for v in values)}</row>"

    rows = row("a", "b", "c") + row("4", "", "6") + row("", "", "9") + row("10", "11", "")
    found = Read(workbook({"One": f'<worksheet xmlns="{MAIN}"><sheetData>{rows}</sheetData></worksheet>'}))
    assert [list(r.values()) for r in found.rows] == [
        ["4", None, "6"],
        [None, None, "9"],
        ["10", "11", None],
    ]


def test_a_heading_row_after_the_end_is_not_an_empty_file() -> None:
    with pytest.raises(RefusedError, match="nothing from row 500 on"):
        Read(b"id,name\n1,a\n", choices={"heading_row": 500})


def test_an_old_mac_workbook_counts_days_from_1904() -> None:
    styles = '<cellXfs><xf numFmtId="14"/></cellXfs>'
    body = sheet([["day", "n"], [43830, 1]]).replace('<c r="A2">', '<c r="A2" s="0">')
    book = Read(workbook({"S": body}, styles=styles, book='<workbookPr date1904="1"/>'))
    assert book.rows[0]["day"] == "2024-01-01"


def test_every_sheet_is_a_table_and_the_rest_are_explained() -> None:
    table = sheet([["id", "name"], [1, "a"]])
    made = workbook(
        {"Clients": table, "Old": table, "Notes": sheet([["Only a title"]]), "Tickets": table}, states=' state="hidden"'
    )
    got = Read(made)
    assert list(got.tables) == ["Clients", "Tickets"]
    assert got.whole.left_out == [("Old", "It is hidden."), ("Notes", "There are no rows under the headings.")]
    assert list(Read(made, choices={"table": "Tickets"}).tables) == ["Tickets"]
    for gone in ("Old", "Clients 2026"):
        with pytest.raises(RefusedError, match="A tab that is copied is no longer there") as refused:
            Read(made, choices={"table": gone})
        assert f"“{gone}” was renamed" in refused.value.text
    with pytest.raises(RefusedError, match="no rows"):
        Read(made, choices={"table": "Notes"})


def test_a_cell_far_away_costs_nothing() -> None:
    far = f'<row r="1048576">{cell("XFD1048576", "stray")}</row></sheetData>'
    body = sheet([["id", "name"], [1, "a"], [2, "b"]]).replace("</sheetData>", far)
    got = Read(workbook({"Clients": body}))
    assert (got.note["rows"], got.note["skipped"], got.note["skipped_rows"]) == (2, 1, [1_048_576])


def test_reads_parquet() -> None:
    held = io.BytesIO()
    table = pa.table(
        {
            "id": pa.array([1, 2], pa.int32()),
            "float_id": [1001.0, None],
            "fee": pa.array([Decimal("12.50"), None]),
            "day": pa.array([dt.date(2024, 1, 2), None]),
            "at": pa.array([dt.datetime(2024, 1, 2, 3, 4, 5, 999_999), None], pa.timestamp("us")),
            "zoned": pa.array([dt.datetime(2024, 1, 2, 3), None], pa.timestamp("ns", "Europe/Paris")),
            "ok": [True, None],
            "tags": [["a", "b"], None],
            "kind": pa.array(["x", None]).dictionary_encode(),
            "raw": pa.array([b"caf\xc3\xa9", None]),
            "blank": ["  ", "y" * 5000],
        }
    )
    pq.write_table(table, held)
    got = Read(held.getvalue())
    assert got.rows[0] == {
        "id": "1",
        "float_id": "1001",
        "fee": "12.50",
        "day": "2024-01-02",
        "at": "2024-01-02 03:04:05",
        "zoned": "2024-01-02 03:00:00",
        "ok": "Yes",
        "tags": '["a", "b"]',
        "kind": "x",
        "raw": "café",
        "blank": None,
    }
    assert {name: value for name, value in got.rows[1].items() if value} == {"id": "2", "blank": "y" * 4000}
    assert got.note["shortened"] == 1


def test_says_how_far_it_is() -> None:
    got = Read(b"id,name\n" + b"1,Aldermere Dental\n" * 400_000)
    assert len(got.progress) > 5
    assert got.progress == sorted(got.progress)


def test_the_file_must_be_the_one_that_was_kept() -> None:
    with pytest.raises(Exception, match="Damaged"):
        Read(PLAIN.encode(), size=len(PLAIN) - 1)
    with pytest.raises(RefusedError, match="empty"):
        Read(b"")
