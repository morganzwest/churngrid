"""A file whose rows are scored and not kept."""

import base64
import json

from churngrid_contract.models import SentLine
from churngrid_service.sealed import decrypt, encrypt
from files import KEY, START
from test_jobs import storage  # noqa: F401

from churngrid_reader import records
from churngrid_reader.jobs import run

CALLS = "tbl_01HZZZZZZZZZZZZZZZZZZZZZZZ"
COLUMNS = [
    {"name": "ID", "type": "category", "writing": {}, "keep": True},
    {"name": "Fee", "called": "Monthly fee", "type": "number", "writing": {}, "keep": True},
    {"name": "Start", "type": "date", "writing": {"day_first": True}, "keep": True},
    {"name": "Paid", "type": "yes_no", "writing": {}, "keep": True},
]


def ask(storage, contents: bytes) -> tuple[dict, list[dict]]:  # noqa: F811
    files, url = storage
    files["/a"] = b"".join(encrypt([contents], KEY, START))
    key = base64.b64encode(KEY).decode()
    start = base64.b64encode(START).decode()
    got = run(
        {
            "do": "records",
            "file": {"url": f"{url}/a", "key": key, "size": len(contents), "headers": {}},
            "choices": {},
            "table": None,
            "columns": COLUMNS,
            "key": "ID",
            "unmatched": [CALLS],
            "records": {"url": f"{url}/b", "key": key, "start": start, "headers": {"if-none-match": "*"}},
        },
        lambda _: None,
    )
    made = b"".join(decrypt([files["/b"]], KEY)) if "/b" in files else b""
    return got, [json.loads(line) for line in made.splitlines()]


def test_every_row_becomes_a_record_or_says_what_is_wrong(storage) -> None:  # noqa: F811
    got, made = ask(
        storage,
        b'Clients in March\n\nID,Monthly fee,Start,Paid,Note\n a1 ,"1,200",03/04/2025,yes,x\n'
        b"a2,lots,31/02/2025,no,\n,5,,,\n",
    )
    assert got == {"found": {"rows": 3, "skipped": 0, "skipped_rows": []}}
    assert [SentLine.model_validate(line) for line in made]
    one = {"ID": "a1", "Fee": 1200.0, "Start": "2025-04-03", "Paid": True}
    # Numbered as a spreadsheet does, with the headings on row 3. What no column of the data map is called is left out
    assert made[0] == {
        "row": 4,
        "id": "a1",
        "one": {"record_id": "a1", "record": one, "related": [], "unmatched": [CALLS]},
    }
    assert [(line["row"], line["id"], [p["field"] for p in line["problems"]]) for line in made[1:]] == [
        (5, "a2", ["Fee", "Start"]),
        (6, None, ["ID"]),
    ]


def test_rows_keep_their_numbers_when_some_are_left_out(storage) -> None:  # noqa: F811
    got, made = ask(storage, b"ID,Start\na,\n\n , \nb,\nc,,too,many\nd,\n")
    assert got == {"found": {"rows": 3, "skipped": 1, "skipped_rows": [6]}}
    assert [(line["row"], line["id"]) for line in made] == [(2, "a"), (5, "b"), (7, "d")]


def test_a_file_that_becomes_too_large_is_refused(storage, monkeypatch) -> None:  # noqa: F811
    monkeypatch.setattr(records, "MOST_BYTES", 100)
    got, made = ask(storage, b"ID,Start\n1,\n2,\n3,\n")
    assert got["refused"]["title"] == "This file is too large to score at once"
    assert made == []


def test_too_many_rows_are_refused_and_nothing_is_written(storage, monkeypatch) -> None:  # noqa: F811
    monkeypatch.setattr(records, "MOST", 2)
    got, made = ask(storage, b"ID,Start\n1,\n2,\n3,\n")
    assert got["refused"]["title"] == "This file has more than 2 rows"
    assert made == []
