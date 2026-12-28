"""What other systems sent since the newest copy, which it stands over."""

import json
from datetime import date
from typing import Any

import polars as pl
from churngrid_contract.models import TableCopies
from conftest import Storage

from churngrid_engine.prepare.tables import Table, Want, stored

MARCH, JUNE = date(2026, 3, 1), date(2026, 6, 1)
# One is called what polars would read as a pattern
TYPES = {"id": "id", "fee": "number", "since": "date", "vip": "yes_no", "^.*$": "text"}
KEPT = dict(zip(TYPES, (pl.String, pl.Float64, pl.Date, pl.Boolean, pl.String), strict=True))
WANTS: list[Want] = [
    ("text", "id"),
    ("number", "fee"),
    ("day", "since"),
    ("yes", "vip"),
    ("text", "^.*$"),
]


def table(storage: Storage, sent: dict[str, Any]) -> Table:
    def part(name: str, *rows: tuple[Any, ...]) -> list[dict[str, Any]]:
        return storage.copy(name, pl.DataFrame(rows, KEPT, orient="row"), "id", parts=1)

    same = part("same", ("R1", 1.0, MARCH, True, "x"), ("R3", 3.0, None, None, None))
    old = part("old", ("R2", 2.0, MARCH, None, "y"))
    new = part("new", ("R2", 5.0, JUNE, None, "y"), ("R2", 6.0, JUNE, None, None))
    given = {
        "table": f"tbl_{'0' * 26}",
        "name": "Clients",
        "columns": [{"name": name, "type": kind} for name, kind in TYPES.items()],
        "copies": [
            {"taken": str(MARCH), "parts": [*same, *old]},
            {"taken": str(JUNE), "parts": [*same, *new]},
        ],
        "later": {"key": "id", "rows": [{"record": r, "values": v} for r, v in sent.items()]},
    }
    return stored(TableCopies.model_validate_json(json.dumps(given)))


def test_what_was_sent_stands_over_the_newest_copy_alone(storage: Storage) -> None:
    sent = {
        # What is left out stays, and null is unknown. It counts for every row of a record
        "R2": {"id": "R2", "fee": 9.5, "^.*$": None},
        "R1": {"since": "2026-05-04", "vip": False},
        "N1": {"id": "N1", "since": "2026-05-05", "vip": True, "^.*$": "z", "fee": "no number"},
    }
    found = table(storage, sent)
    before, now = found.frames(WANTS)
    assert before.rows() == [
        ("R1", 1, MARCH, 1, "x"),
        ("R3", 3, None, None, None),
        ("R2", 2, MARCH, None, "y"),
    ]
    changed = [
        ("R1", 1, date(2026, 5, 4), 0, "x"),
        ("R3", 3, None, None, None),
        ("R2", 9.5, JUNE, None, None),
        ("R2", 9.5, JUNE, None, None),
        ("N1", None, date(2026, 5, 5), 1, "z"),
    ]
    assert now.rows() == changed
    # Also without the column that tells whose a row is
    assert found.newest(WANTS[1:]).rows() == [row[1:] for row in changed]
    # In the same order as the rows
    assert [list(blanks) for blanks in found.blanks()] == [[0, 3, 1], [0, 3, 2, 2, 1]]


def test_nobody_new_changes_nothing_else(storage: Storage) -> None:
    found = table(storage, {"R1": {"fee": 8}})
    assert found.newest(WANTS)["number:fee"].to_list() == [8, 3, 5, 6]
