"""Copies: what is in the parts, when a part is written again, and what never changes a fingerprint."""

import base64
import io
import json
import random
import tempfile
from typing import Any
from zlib import crc32

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from churngrid_contract.models import ColumnPlan
from churngrid_service.sealed import decrypt, encrypt
from files import KEY, START, sheet, workbook
from test_jobs import storage  # noqa: F401

from churngrid_reader import copying
from churngrid_reader.copying import MOST_PARTS, Copy, fingerprint, how_many
from churngrid_reader.jobs import run

TICKETS = {"ticket_id": "id", "client_id": "category", "opened_on": "date", "hours": "number", "urgent": "yes_no"}


def plan(types: dict[str, str], keep: tuple[str, ...] = (), **writing: Any) -> list[dict[str, Any]]:
    return [
        {"name": n, "type": t, "writing": writing.get(n, {}), "keep": not keep or n in keep} for n, t in types.items()
    ]


class Made:
    """One copy of a file, through the job itself and the stand-in for storage."""

    def __init__(
        self,
        place,
        contents: bytes,
        columns: list,
        key: str | None,
        name: str,
        last: list[str] | None = None,
        table: str | None = None,
        blocked: dict[str, Any] | None = None,
    ) -> None:
        self.files, url = place
        self.files["/in"] = b"".join(encrypt([contents], KEY, START))
        self.name = name
        lock = base64.b64encode(KEY).decode()
        parts = [
            {
                "url": f"{url}/{name}/{i}",
                "key": lock,
                "start": base64.b64encode(START).decode(),
                "headers": {"if-none-match": "*"},
            }
            for i in range(MOST_PARTS)
        ]
        self.steps: list[int] = []
        self.answer = run(
            {
                "do": "copy",
                "file": {"url": f"{url}/in", "key": lock, "size": len(contents), "headers": {}},
                "choices": {},
                "table": table,
                "plan": {
                    "columns": columns,
                    "key": key,
                    "last": last or [],
                    "parts": parts,
                    **({"blocked": blocked} if blocked else {}),
                },
            },
            self.steps.append,
        )

    @property
    def parts(self) -> list[dict[str, Any]]:
        return self.answer["copied"]["parts"]

    @property
    def fingerprints(self) -> list[str]:
        return [part["fingerprint"] for part in self.parts]

    def part(self, number: int) -> pq.ParquetFile:
        return pq.ParquetFile(io.BytesIO(b"".join(decrypt([self.files[f"/{self.name}/{number}"]], KEY))))

    def rows(self) -> list[dict[str, Any]]:
        return [
            row for i, p in enumerate(self.parts) if p["size"] is not None for row in self.part(i).read().to_pylist()
        ]


def tickets(count: int, clients: int = 40) -> list[str]:
    chance = random.Random(3)
    return [
        f"T-{i},C-{chance.randrange(clients)},{chance.randint(1, 28):02}/03/2025,{chance.randint(1, 90) / 10},{chance.choice('YN')}"
        for i in range(count)
    ]


HEAD = "ticket_id,client_id,opened_on,hours,urgent"


def text(rows: list[str]) -> bytes:
    return "\n".join([HEAD, *rows]).encode()


def test_a_sheet_is_copied_by_its_name(storage) -> None:  # noqa: F811
    book = workbook(
        {
            "Clients": sheet([["client_id", "seats"], ["C-1", 12], ["C-2", 4]]),
            "Tickets & calls": sheet([["ticket_id", "hours"], ["T-1", 1.5], ["T-2", 2]]),
        }
    )
    made = Made(
        storage, book, plan({"ticket_id": "id", "hours": "number"}), "ticket_id", "book", table="Tickets & calls"
    )
    assert sorted(made.rows(), key=lambda r: r["ticket_id"]) == [
        {"ticket_id": "T-1", "hours": 1.5},
        {"ticket_id": "T-2", "hours": 2.0},
    ]


def test_a_date_that_is_still_to_come_is_not_the_latest(storage) -> None:  # noqa: F811
    body = f"{HEAD}\nT-1,C-1,03/04/2025,1,yes\nT-2,C-1,01/01/2999,1,yes\n"
    made = Made(storage, body.encode(), plan(TICKETS), "client_id", "a")
    assert [c["last"] for c in made.answer["copied"]["columns"] if c["last"]] == ["2025-04-03"]


def test_every_column_has_its_type(storage) -> None:  # noqa: F811
    body = f'{HEAD}\nT-1, C-1 ,03/04/2025,"£1,200.50",yes\nT-2,C-1,31/02/2025,n/a,maybe\nT-3,,,,\n'
    made = Made(storage, body.encode(), plan(TICKETS), "client_id", "a")
    day = made.rows()[0]["opened_on"]
    assert made.rows() == [
        {"ticket_id": "T-1", "client_id": "C-1", "opened_on": day, "hours": 1200.5, "urgent": True},
        {"ticket_id": "T-2", "client_id": "C-1", "opened_on": None, "hours": None, "urgent": None},
        {"ticket_id": "T-3", "client_id": None, "opened_on": None, "hours": None, "urgent": None},
    ]
    assert day.isoformat() == "2025-04-03"
    copied = made.answer["copied"]
    assert (copied["rows"], copied["no_key"]) == (3, 1)
    assert copied["misfits"] == [{"column": c, "count": 1} for c in ("opened_on", "hours", "urgent")]
    # The page about the data says since when nothing new has come. The answer goes to the API as JSON
    last = {c["name"]: c["last"] for c in json.loads(json.dumps(copied))["columns"]}
    assert last == dict.fromkeys(TICKETS) | {"opened_on": "2025-04-03"}
    assert made.answer["shape"] == {"missing": [], "added": []}


def test_columns_nobody_wants_are_never_written(storage) -> None:  # noqa: F811
    made = Made(storage, text(tickets(5)), plan(TICKETS, keep=("ticket_id", "client_id")), "client_id", "a")
    assert list(made.rows()[0]) == ["ticket_id", "client_id"]


def test_the_same_rows_give_the_same_fingerprint_in_any_order(storage) -> None:  # noqa: F811
    rows = tickets(3000)
    first = Made(storage, text(rows), plan(TICKETS), "client_id", "a")
    random.Random(1).shuffle(rows)
    second = Made(storage, text(rows), plan(TICKETS), "client_id", "b", last=first.fingerprints)
    assert second.fingerprints == first.fingerprints
    assert [part["size"] for part in second.parts] == [None] * len(first.parts)
    assert not [name for name in storage[0] if name.startswith("/b/")]
    # Nor does the order matter when nothing says what the rows are about
    one = Made(storage, text(rows), plan(TICKETS), None, "c").fingerprints
    assert Made(storage, text(rows[::-1]), plan(TICKETS), None, "d").fingerprints == one


def test_only_the_parts_that_changed_are_written_again(storage, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    monkeypatch.setattr(copying, "ROWS_IN_PART", 100)
    rows = tickets(3000, clients=500)
    first = Made(storage, text(rows), plan(TICKETS), "client_id", "a")
    assert len(first.parts) == 32
    assert sum(part["rows"] for part in first.parts) == 3000
    second = Made(
        storage, text([*rows, "T-9999,C-7,01/04/2025,1,Y"]), plan(TICKETS), "client_id", "b", first.fingerprints
    )
    changed = [i for i, part in enumerate(second.parts) if part["size"] is not None]
    assert changed == [crc32(b"C-7") % 256 % 32]
    assert second.steps == sorted(second.steps) and second.steps[-1] == 100


@pytest.mark.parametrize("change", ["value", "name", "type", "blank"])
def test_any_change_at_all_changes_the_fingerprint(change: str) -> None:
    before = pa.table({"a": pa.array(["1", "", None]), "b": pa.array([1.0, None, 0.0])})
    after = {
        "value": lambda: before.set_column(1, "b", pa.array([1.0, None, 0.5])),
        "name": lambda: before.rename_columns(["a", "c"]),
        "type": lambda: before.set_column(1, "b", pa.array(["1.0", None, "0.0"])),
        "blank": lambda: before.set_column(1, "b", pa.array([1.0, 0.0, 0.0])),
    }[change]()
    assert fingerprint(before) != fingerprint(after)
    # Two cells cannot be told apart by moving a letter from one to the next
    assert fingerprint(pa.table({"a": ["ab", "c"]})) != fingerprint(pa.table({"a": ["a", "bc"]}))
    # Nor does it matter how the rows were held in memory
    assert fingerprint(pa.concat_tables([before.slice(0, 1), before.slice(1)])) == fingerprint(before)


def test_a_record_is_all_in_one_part_and_together(storage, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    monkeypatch.setattr(copying, "ROWS_IN_PART", 500)
    monkeypatch.setattr(copying, "ROWS_IN_GROUP", 100)
    made = Made(storage, text(tickets(4000, clients=300)), plan(TICKETS), "client_id", "a")
    where: dict[str, set[int]] = {}
    for number in range(len(made.parts)):
        file = made.part(number)
        keys = file.read(["client_id"])["client_id"].to_pylist()
        assert keys == sorted(keys)
        for key in keys:
            where.setdefault(key, set()).add(number)
        groups = [file.metadata.row_group(i).column(1).statistics for i in range(file.num_row_groups)]
        assert [(g.min, g.max) for g in groups] == [
            (keys[i], keys[min(i + 99, len(keys) - 1)]) for i in range(0, len(keys), 100)
        ]
    assert {len(parts) for parts in where.values()} == {1}


def test_more_rows_than_fit_in_memory_give_the_same_copy(monkeypatch: pytest.MonkeyPatch) -> None:
    columns = [ColumnPlan.model_validate(column) for column in plan(TICKETS)]
    table = pa.table(
        {
            name: pa.array(values, pa.string())
            for name, values in zip(TICKETS, zip(*(r.split(",") for r in tickets(20_000)), strict=True), strict=True)
        }
    )
    wrote: dict[tuple[str, int], int] = {}

    def made(name: str) -> list[dict[str, Any]]:
        monkeypatch.setattr(copying, "send", lambda given, source: {"size": sum(map(len, source))})
        with tempfile.TemporaryFile() as scratch:
            copy = Copy(columns, "client_id", scratch)
            for batch in table.to_batches(700):
                copy.add(batch)
            wrote[(name, 0)] = scratch.seek(0, io.SEEK_END)
            scratch.seek(0)
            held = scratch.read()
            # Long enough not to turn up in encrypted bytes by chance, as three letters do in one run of ten
            assert b"T-1234" not in held and b"/03/2025" not in held
            return copy.finish([], [None] * MOST_PARTS)  # type: ignore[list-item]

    whole = made("memory")
    monkeypatch.setattr(copying, "HELD", 50_000)
    assert made("disk") == whole
    assert wrote[("memory", 0)] == 0 and wrote[("disk", 0)] > 100_000


def test_how_many_parts() -> None:
    assert [how_many(rows, 0) for rows in (0, 50_000, 50_001, 1_000_000, 20_000_000, 10**9)] == [1, 1, 2, 32, 256, 256]
    # Growing a little is no reason to write everything again
    assert [how_many(rows, 1) for rows in (10, 99_000, 101_000)] == [1, 1, 4]
    assert [how_many(rows, 32) for rows in (400_000, 3_000_000, 300_000, 4_000_000)] == [32, 32, 8, 128]


def test_a_missing_column_stops_the_copy_and_a_new_one_is_described(storage) -> None:  # noqa: F811
    renamed = text(tickets(50)).replace(b"hours", b"time_spent")
    made = Made(storage, renamed, plan(TICKETS), "client_id", "a")
    assert "copied" not in made.answer
    assert made.answer["shape"]["missing"] == ["hours"]
    (added,) = made.answer["shape"]["added"]
    assert (added["name"], added["type"]) == ("time_spent", "number")
    assert not [name for name in storage[0] if name.startswith("/a/")]
    # Losing a column that nobody uses changes nothing
    keep = tuple(name for name in TICKETS if name != "hours")
    fine = Made(storage, renamed, plan(TICKETS, keep=keep), "client_id", "b").answer
    assert fine["copied"]["rows"] == 50
    assert [column["name"] for column in fine["shape"]["added"]] == ["time_spent"]


def test_a_name_that_comes_late_is_not_missing(storage) -> None:  # noqa: F811
    lines = "\n".join(['{"id": 1}'] * 30_000 + ['{"id": 2, "fee": 5}'])
    made = Made(storage, lines.encode(), plan({"id": "id", "fee": "number"}), "id", "a")
    assert made.answer["copied"]["rows"] == 30_001
    assert [row for row in made.rows() if row["fee"]] == [{"id": "2", "fee": 5.0}]
