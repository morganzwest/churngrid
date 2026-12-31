"""Erasing one record: everything that is about it goes, nothing else does, and it stays away."""

import base64
import hashlib
import hmac
import io
import json
from types import SimpleNamespace
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
from churngrid_contract.models import AlikeResult, Blocked, ColumnPlan, EraseResult, Since, TraceResult
from churngrid_service.sealed import decrypt, encrypt
from files import KEY, START
from test_copying import Made, plan, text
from test_jobs import storage  # noqa: F401

from churngrid_reader.connector import Column, Table
from churngrid_reader.copying import Copy, fingerprint
from churngrid_reader.database import _changes
from churngrid_reader.jobs import run
from churngrid_reader.table import Notes

LOCK = base64.b64encode(KEY).decode()
CLIENTS = pa.table(
    {
        "client_id": ["HB-1042", "HB-1043", "hb 77", "HB-77", None],
        "account": pa.array([5001.0, 5002.0, 5003.0, 5003.0, None]),
        "company": ["Harbour IT Ltd", "Tidewell", "Marlow", "Marlow", None],
    }
)


class Files:
    """Some Parquet files in the stand-in for storage."""

    def __init__(self, place, **tables: pa.Table) -> None:
        self.files, self.url = place
        self.sizes: dict[str, int] = {}
        for name, table in tables.items():
            out = io.BytesIO()
            pq.write_table(table, out, compression="zstd", row_group_size=3)
            self.sizes[name] = len(out.getvalue())
            self.files[f"/{name}"] = b"".join(encrypt([out.getvalue()], KEY, START))

    def read(self, name: str) -> pq.ParquetFile:
        return pq.ParquetFile(io.BytesIO(b"".join(decrypt([self.files[f"/{name}"]], KEY))))

    def pass_to(self, name: str) -> dict[str, Any]:
        return {"url": f"{self.url}/{name}", "key": LOCK, "size": self.sizes[name], "headers": {}}

    def erase(self, names: list[str], meant: list[dict], *, look: bool = False, **more: Any) -> dict[str, Any]:
        into = {"key": LOCK, "start": base64.b64encode(START).decode(), "headers": {}}
        files = [
            {
                "file": self.pass_to(name),
                "into": None if look else {"url": f"{self.url}/{name}", **into},
                "rows": more.get("rows", {}).get(name),
            }
            for name in names
        ]
        asked = {"tell": [], "notes": [], "show": 0, "key": None, **{k: v for k, v in more.items() if k != "rows"}}
        said = run({"do": "erase", "files": files, "meant": meant, **asked}, lambda _: None)
        # What crosses is JSON, and exactly what the contract allows
        assert EraseResult.model_validate(json.loads(json.dumps(said)))
        for name, found in zip(names, said["files"], strict=True):
            if found["written"]:
                self.sizes[name] = found["written"]["size"]
        return said

    def trace(self, *records: str, known: list[dict] | None = None) -> dict[str, Any]:
        said = run(
            {
                "do": "trace",
                "parts": [self.pass_to(name) for name in self.sizes],
                "meant": [meant("client_id", *records)],
                "columns": ["client_id", "account", "company", "not here"],
                "known": known or [],
            },
            lambda _: None,
        )
        assert TraceResult.model_validate(said)
        return {
            "rows": said["rows"],
            **{k: {c["column"]: (c["exact"], c["tidy"]) for c in said[k]} for k in ("own", "shared")},
        }


def meant(column: str, *exact: str, tidy: tuple[str, ...] = ()) -> dict[str, Any]:
    return {"column": column, "exact": list(exact), "tidy": list(tidy)}


def test_finds_what_a_record_is_known_by(storage) -> None:  # noqa: F811
    found = Files(storage, old=CLIENTS.slice(0, 2), new=CLIENTS).trace("HB-1042")
    assert found["rows"] == 2
    assert found["own"]["client_id"] == (["HB-1042"], ["hb1042"])
    # A number is written as other tables write it
    assert found["own"]["account"] == (["5001"], ["5001"])
    assert found["own"]["company"][0] == ["Harbour IT Ltd"]
    assert found["own"]["not here"] == ([], [])


def test_says_what_another_record_has_too(storage) -> None:  # noqa: F811
    known = [meant("client_id", "HB-77", tidy=("hb77",)), meant("account", "5003", tidy=("5003",))]
    found = Files(storage, a=CLIENTS).trace("HB-77", known=known)
    # Nobody else is written HB-77, but one other means the same once it is tidied
    assert found["shared"] == {"client_id": ([], ["hb77"]), "account": (["5003"], ["5003"])}


def test_finds_what_several_records_are_known_by(storage) -> None:  # noqa: F811
    found = Files(storage, a=CLIENTS).trace("HB-1042", "HB-1043", known=[meant("client_id", "HB-1042", "HB-1043")])
    assert found["rows"] == 2
    assert found["own"]["account"][0] == ["5001", "5002"]
    # One of them is nobody else to the other
    assert found["shared"]["client_id"] == ([], [])


def test_only_the_rows_of_the_record_go(storage) -> None:  # noqa: F811
    tickets = pa.table({"who": ["HB-1042", "hb1042", "HB-1043", "HB-10420", None], "hours": [1.0, 2.0, 3.0, 4.0, 5.0]})
    files = Files(storage, a=tickets, b=tickets.slice(2))
    before = files.files["/b"]
    said = files.erase(["a", "b"], [meant("who", "HB-1042", tidy=("hb1042",))], tell=["hours"], show=1, key="who")
    assert [(f["rows"], f["erased"]) for f in said["files"]] == [(3, 2), (3, 0)]
    assert files.read("a").read().to_pylist() == tickets.slice(2).to_pylist()
    # A file without it is not touched
    assert files.files["/b"] == before and said["files"][1]["fingerprint"] is None
    assert said["files"][0]["fingerprint"] == fingerprint(tickets.slice(2))
    assert said["told"] == [{"column": "hours", "values": ["1", "2"]}]
    assert said["shown"] == [{"file": 0, "row": {"who": "HB-1042", "hours": 1.0}}]


def test_only_looking_changes_nothing(storage) -> None:  # noqa: F811
    files = Files(storage, a=CLIENTS)
    before = files.files["/a"]
    said = files.erase(["a"], [meant("client_id", "HB-1042")], look=True, show=5)
    assert (said["files"][0]["erased"], said["files"][0]["written"]) == (1, None)
    assert [s["row"]["company"] for s in said["shown"]] == ["Harbour IT Ltd"]
    assert files.files["/a"] == before


def test_each_different_row_is_shown_once_and_says_when_there_are_more(storage, monkeypatch) -> None:  # noqa: F811
    mine = pa.table({"who": ["HB-1042"] * 4, "hours": [1.0, 1.0, 2.0, 3.0]})
    files = Files(storage, old=mine.slice(0, 2), new=mine)
    who = [meant("who", "HB-1042")]
    every = files.erase(["old", "new"], who, look=True, show=5)
    assert ([s["row"]["hours"] for s in every["shown"]], every["cut"]) == ([1.0, 2.0, 3.0], False)
    some = files.erase(["old", "new"], who, look=True, show=2)
    assert (len(some["shown"]), some["cut"]) == (2, True)
    # All of it crosses in one line, which has a largest size
    monkeypatch.setattr("churngrid_reader.erasing.MOST_SHOWN", 40)
    least = files.erase(["old", "new"], who, look=True, show=5)
    assert (len(least["shown"]), least["cut"]) == (1, True)


def test_a_note_comes_back_as_the_fingerprint_its_answer_is_kept_under(storage) -> None:  # noqa: F811
    notes = pa.table(
        {"who": ["HB-1042", "HB-1042", "HB-1043"], "note": ["\u00a0Zoë rang, again\r\n", None, "Somebody else"]}
    )
    said = Files(storage, a=notes).erase(["a"], [meant("who", "HB-1042")], look=True, notes=["note", "not here"])
    # The same as in the test of `packages/enrich`
    assert said["notes"] == ["4e0a6b65701f9dfc"]


def test_a_second_try_says_what_the_first_one_wrote(storage) -> None:  # noqa: F811
    files = Files(storage, a=CLIENTS)
    first = files.erase(["a"], [meant("client_id", "HB-1042")], rows={"a": 5})["files"][0]
    again = files.erase(["a"], [meant("client_id", "HB-1042")], rows={"a": 5})["files"][0]
    assert again == {"rows": 4, "erased": 0, "fingerprint": first["fingerprint"], "written": None}


def test_a_file_stays_as_it_was_apart_from_the_rows(storage) -> None:  # noqa: F811
    kept = CLIENTS.cast(pa.schema([("client_id", pa.large_string()), *list(CLIENTS.schema)[1:]]))
    files = Files(storage, a=pa.concat_tables([kept] * 4))
    files.erase(["a"], [meant("client_id", "HB-1042")], key="client_id")
    left = files.read("a")
    # One record is looked up by its group, so the groups stay small
    assert left.metadata.row_group(0).num_rows == 3 and left.metadata.num_rows == 16
    assert left.metadata.row_group(0).column(0).statistics.max == "hb 77"


def test_the_last_row_can_go_and_a_column_can_be_missing(storage) -> None:  # noqa: F811
    files = Files(storage, a=CLIENTS.slice(0, 1), b=pa.table({"other": ["HB-1042"]}))
    said = files.erase(["a", "b"], [meant("client_id", "HB-1042")])
    assert [(f["rows"], f["erased"]) for f in said["files"]] == [(0, 1), (1, 0)]
    assert files.read("a").read().num_rows == 0
    assert files.erase(["a"], [meant("client_id", "HB-1042")])["files"][0]["rows"] == 0


def test_lists_every_way_to_write_an_id(storage) -> None:  # noqa: F811
    old = pa.table({"client_id": ["HB-77", "HB-1042"], "company": ["Marlow", "Harbour IT Ltd"]})
    files = Files(storage, old=old, new=CLIENTS, other=pa.table({"record_id": ["HB-77"]}))
    asked = {
        "do": "alike",
        "files": [files.pass_to(name) for name in files.sizes],
        "meant": meant("client_id", "HB-77", tidy=("hb77",)),
    }
    said = run({**asked, "name": "company"}, lambda _: None)
    assert AlikeResult.model_validate(said)
    assert said["found"] == [
        {"id": "HB-77", "name": "Marlow", "first": 0, "last": 1},
        {"id": "hb 77", "name": "Marlow", "first": 1, "last": 1},
    ]
    # A file of scores has no names
    assert run({**asked, "name": None}, lambda _: None)["found"][0]["name"] is None
    # Something that is no ID is still found as it is written
    dash = Files(storage, a=pa.table({"client_id": ["--", "-"]}))
    asked = {"do": "alike", "files": [dash.pass_to("a")], "meant": meant("client_id", "-", tidy=("-",)), "name": None}
    assert [one["id"] for one in run(asked, lambda _: None)["found"]] == ["-"]


def blocked(column: str, value: str, tidied: str | None = None, **more: list[str]) -> dict[str, Any]:
    def kept(*given: str) -> list[str]:
        return [hmac.new(KEY, one.encode(), hashlib.sha256).hexdigest() for one in given]

    lists = {"near": kept(*more.get("near", [])), "allowed": kept(*more.get("allowed", []))}
    tidy = kept(tidied) if tidied else []
    return {"key": LOCK, "columns": [{"column": column, "exact": kept(value), "tidy": tidy, **lists}]}


def test_whoever_was_erased_does_not_come_back(storage) -> None:  # noqa: F811
    rows = ["T-1,C-7,01/04/2025,1,Y", "T-2,c 7,01/04/2025,2,Y", "T-3,C-70,01/04/2025,3,maybe", "T-4,,01/04/2025,4,N"]
    columns = plan({"ticket_id": "id", "client_id": "category", "opened_on": "date", "hours": "number"})
    exact = Made(storage, text(rows), columns, "client_id", "a", blocked=blocked("client_id", "C-7"))
    assert {r["ticket_id"] for r in exact.rows()} == {"T-2", "T-3", "T-4"}
    tidied = Made(storage, text(rows), columns, "client_id", "b", blocked=blocked("client_id", "C-7", "c7"))
    assert {r["ticket_id"] for r in tidied.rows()} == {"T-3", "T-4"}
    copied = tidied.answer["copied"]
    assert (copied["rows"], copied["blocked"], copied["alike"], copied["no_key"]) == (2, 2, 0, 1)
    # The numbers that the source page shows are of the rows that are left
    assert next(c["distinct"] for c in copied["columns"] if c["name"] == "hours") == 2
    # With nobody blocked in any of its columns, it is the copy it always was
    other = Made(storage, text(rows), columns, "client_id", "c", blocked=blocked("not here", "C-7"))
    assert other.fingerprints == Made(storage, text(rows), columns, "client_id", "d").fingerprints


def test_one_that_is_only_like_an_erased_one_is_counted_and_can_be_let_in(storage) -> None:  # noqa: F811
    rows = [f"T-{i},{who},01/04/2025,{i},Y" for i, who in enumerate(["C-7", "c 7", "C-07", "c 7", "C-8"])]
    columns = plan({"ticket_id": "id", "client_id": "category", "opened_on": "date", "hours": "number"})

    def copied(at: str, **more: Any) -> tuple[set[str], int, int]:
        made = Made(storage, text(rows), columns, "client_id", at, blocked=blocked("client_id", "C-7", **more))
        answer = made.answer["copied"]
        return {r["client_id"] for r in made.rows()}, answer["blocked"], answer["alike"]

    assert copied("a", near=["c7"]) == ({"C-8"}, 4, 3)
    assert copied("b", near=["c7"], allowed=["c 7"]) == ({"c 7", "C-8"}, 2, 1)
    # Whoever was erased stays away, whatever anybody says later
    assert copied("c", near=["c7"], allowed=["C-7", "c 7"]) == ({"c 7", "C-8"}, 2, 1)
    # Rows of a joined table are the erased one's, unless they write the ID as the other one does
    assert copied("d", tidied="c7", allowed=["c 7"]) == ({"c 7", "C-8"}, 2, 0)


def test_an_erased_one_that_was_written_anew_has_every_row_read(storage) -> None:  # noqa: F811
    """A database still has as many rows as before, so their number does not say that one of them is only alike now."""
    columns = [ColumnPlan.model_validate(c) for c in plan({"client_id": "id", "changed_at": "category"})]
    files = Files(storage, part=pa.table({"client_id": ["C-8", "C-9"], "changed_at": ["1", "1"]}))
    since = Since.model_validate(
        {"mark": {"column": "changed_at", "until": "1"}, "parts": [files.pass_to("part")], "blocked": 1, "alike": 0}
    )
    asked: Any = SimpleNamespace(plan=SimpleNamespace(columns=columns), since=since)
    kept = [
        Column("client_id", "", in_key=1, shown="client_id"),
        Column("changed_at", "", moment=True, shown="changed_at"),
    ]
    table = Table("clients", "", 3, can_write=False, key_size=1, columns=kept)
    lists = Blocked.model_validate(blocked("client_id", "C-7", near=["c7"]))

    def adds_up(changed: str) -> bool:
        made = Copy(columns, "client_id", io.BytesIO(), lists)
        batch = pa.RecordBatch.from_pydict({"client_id": [changed], "changed_at": ["2"]})
        db: Any = SimpleNamespace(since=lambda *given: given[4](batch))
        return _changes(db, made, Notes(), table, kept, asked, "1", 3)

    # The erased one itself was counted before, and so was somebody whom the last copy has
    assert adds_up("C-7")
    assert adds_up("C-8")
    assert not adds_up("c 7")
