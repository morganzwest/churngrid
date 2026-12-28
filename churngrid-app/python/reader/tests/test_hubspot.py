"""HubSpot as a source. The service is a stand-in here, which does what `docs/HUBSPOT.md` says of the real one."""

import base64
import io
import json
import ssl
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pyarrow.parquet as pq
import pytest
from churngrid_service.sealed import decrypt
from files import KEY, START
from test_copying import plan
from test_database import HOST, PASSWORD, certificate  # noqa: F401
from test_jobs import storage  # noqa: F401

from churngrid_reader import hubspot
from churngrid_reader.copying import MOST_PARTS
from churngrid_reader.jobs import run

V = "2026-09"
CHANGED = {"0-1": "lastmodifieddate", "0-2": "hs_lastmodifieddate", "0-3": "hs_lastmodifieddate"}


def prop(name: str, kind: str = "string", own: bool = False, **more: Any) -> dict[str, Any]:
    return {"name": name, "label": name.title(), "type": kind, "hubspotDefined": own, **more}


def at(minute: int) -> str:
    return f"2026-03-01T{10 + minute // 60:02}:{minute % 60:02}:00.123Z"


def moment(said: str) -> int:
    return round(datetime.fromisoformat(said).timestamp() * 1000)


class Crm(ThreadingHTTPServer):
    """One made-up account, behind a stand-in for the guard."""

    daemon_threads = True

    def __init__(self, tls: ssl.SSLContext) -> None:
        super().__init__(("127.0.0.1", 0), Asked)
        self.tls = tls
        self.lines = 0
        self.slept: list[float] = []
        # How much later it seems to be than it is
        self.ahead = 0.0
        self.log: list[tuple[str, float]] = []
        # What to say instead, one after another. Nothing at all for 0
        self.wrong: list[tuple[int, dict[str, str]]] = []
        self.shut: set[str] = set()
        # What every search gets, and until when
        self.searches, self.tired = 200, float("inf")
        self.records: dict[str, dict[int, dict[str, Any]]] = {kind: {} for kind in ("0-1", "0-2", "0-3", "0-5")}
        self.links: dict[tuple[str, str, int], list[tuple[int, str | None]]] = {}
        changed = {kind: prop(CHANGED.get(kind, "hs_lastmodifieddate"), "datetime", True) for kind in self.records}
        self.properties = {
            kind: [
                *(prop("hs_object_id", "number", True), changed[kind], prop("hs_secret", hidden=True)),
                *(prop("hs_never_used", "number", True), prop("hs_blob", "json", True), prop("churngrid_risk")),
            ]
            for kind in self.records
        }
        self.properties["0-2"] += [prop("name", own=True), prop("plan"), prop("seats", "number"), prop("vip", "bool")]

    def now(self) -> float:
        return time.monotonic() + self.ahead

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.ahead += seconds

    def put(self, kind: str, one: int, minute: int = 0, **its: str) -> None:
        its[CHANGED.get(kind, "hs_lastmodifieddate")] = at(minute)
        self.records[kind].setdefault(one, {}).update(its)

    def finish_request(self, request: Any, client: Any) -> None:
        asked = b""
        while not asked.endswith(b"\r\n\r\n"):
            asked += request.recv(1)
        assert asked.startswith(f"CONNECT {HOST}:443 HTTP/1.1".encode())
        self.lines += 1
        request.sendall(b"HTTP/1.1 200 Connected\r\n\r\n")
        with self.tls.wrap_socket(request, server_side=True) as line:
            super().finish_request(line, client)  # type: ignore[arg-type]

    def handle_error(self, *_: object) -> None:
        """The reader hangs up on whatever makes no sense."""

    def answer(self, path: str, query: dict[str, str], body: Any) -> dict[str, Any]:
        root, name, _, kind, *rest = path.strip("/").split("/")
        assert (root, _) == ("crm", V)
        if name == "properties":
            return {"results": self.properties[kind]}
        if name == "associations":
            ids = [int(one["id"]) for one in body["inputs"]]
            assert len(ids) <= 1000
            return {
                "results": [
                    {
                        "from": {"id": str(one)},
                        "to": [
                            {
                                "toObjectId": to,
                                "associationTypes": [{"label": None}, *([{"label": label}] if label else [])],
                            }
                            for to, label in self.links[kind, rest[0], one]
                        ],
                    }
                    for one in ids
                    if (kind, rest[0], one) in self.links
                ]
            }
        records = self.records[kind]

        def said(ids: list[int], names: list[str]) -> dict[str, Any]:
            known = {p["name"] for p in self.properties[kind]}
            return {
                "results": [
                    {
                        "id": str(one),
                        "properties": {n: str(one) if n == "hs_object_id" else records[one].get(n) for n in names},
                    }
                    for one in ids
                    if one in records and known.issuperset(names)
                ]
            }

        if rest == ["batch", "read"]:
            assert len(body["inputs"]) <= 100
            return said([int(one["id"]) for one in reversed(body["inputs"])], body["properties"])
        first = int((body or query).get("after") or 0)
        if not rest:
            limit = int(query["limit"])
            assert limit <= 100 and len(path) + len(query.get("properties", "")) < 8000
            ids = [one for one in sorted(records) if one > first]
            page = said(ids[:limit], query["properties"].split(",") if "properties" in query else [])
            more = str(ids[limit - 1]) if len(ids) > limit else None
        else:
            assert rest == ["search"] and body["limit"] <= 200 and len(json.dumps(body)) <= 3000
            ids = list(records)
            for one in body["filterGroups"][0]["filters"] if body["filterGroups"] else []:
                than, name = int(one["value"]), one["propertyName"]
                fits = {"GT": int.__gt__, "GTE": int.__ge__, "LTE": int.__le__}[one["operator"]]
                if name == "hs_object_id":
                    ids = [i for i in ids if fits(i, than)]
                else:
                    ids = [i for i in ids if fits(moment(records[i][name]), than)]
            (sort,) = body["sorts"]
            name = sort["propertyName"]
            ids.sort(key=lambda i: i if name == "hs_object_id" else records[i][name])
            if sort["direction"] == "DESCENDING":
                ids.reverse()
            last = first + body["limit"]
            assert last <= 10_000
            page = {**said(ids[first:last], body["properties"]), "total": len(ids)}
            more = str(last) if last < len(ids) else None
        return {**page, **({"paging": {"next": {"after": more}}} if more else {})}


class Asked(BaseHTTPRequestHandler):
    server: Crm
    protocol_version = "HTTP/1.1"

    def log_message(self, *_: object) -> None: ...

    def do_GET(self) -> None:
        url = urlsplit(self.path)
        size = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(size)) if size else None
        assert self.headers["authorization"] == f"Bearer {PASSWORD}"
        self.server.log.append((f"{self.command} {url.path}", self.server.now()))
        kind = next((part for part in url.path.split("/") if part.startswith("0-")), "")
        status, headers, said = 200, {}, {}
        if self.server.wrong:
            status, headers = self.server.wrong.pop(0)
            if not status:
                self.close_connection = True
                return
        elif url.path.endswith("/search") and self.server.searches != 200 and self.server.now() < self.server.tired:
            status = self.server.searches
        elif kind in self.server.shut:
            status, said = 403, {"message": f"Not with {PASSWORD}"}
        else:
            said = self.server.answer(url.path, {n: v[0] for n, v in parse_qs(url.query).items()}, body)
        text = json.dumps(said).encode()
        self.send_response(status)
        for name, value in {**headers, "content-length": str(len(text))}.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(text)

    do_POST = do_GET


@pytest.fixture
def crm(certificate, monkeypatch):  # noqa: F811
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificate[1])
    server = Crm(tls)
    server.authority = certificate[0]  # type: ignore[attr-defined]
    monkeypatch.setattr(hubspot, "monotonic", server.now)
    monkeypatch.setattr(hubspot, "sleep", server.sleep)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def given(crm: Crm) -> dict[str, Any]:
    return {
        **{"kind": "hubspot", "host": HOST, "port": 443, "database": "20260041", "user": "oauth"},
        **{"password": PASSWORD, "authority": crm.authority, "token": "made-up"},  # type: ignore[attr-defined]
        "guard": f"http://127.0.0.1:{crm.server_address[1]}",
    }


def look(crm: Crm) -> dict[str, Any]:
    return run({"do": "connect", "database": given(crm)}, lambda _: None)


COLUMNS = {"hs_object_id": "id", "plan": "category", "seats": "number"}


class Made:
    def __init__(
        self,
        crm: Crm,
        place: Any,
        name: str,
        before: "Made | None" = None,
        table: str = "Companies",
        columns: dict[str, str] = COLUMNS,
    ) -> None:
        self.files, url = place
        self.name, self.before = name, before
        lock, start = base64.b64encode(KEY).decode(), base64.b64encode(START).decode()
        once = {"if-none-match": "*"}
        parts = [{"url": f"{url}/{name}/{i}", "key": lock, "start": start, "headers": once} for i in range(MOST_PARTS)]
        since = None
        if before:
            sizes = [len(b"".join(decrypt([before.at(i)], KEY))) for i in range(len(before.parts))]
            since = {
                "mark": before.answer["mark"],
                "parts": [
                    {"url": f"{url}{before.where(i)}", "key": lock, "size": size, "headers": {}}
                    for i, size in enumerate(sizes)
                ],
            }
        last = [part["fingerprint"] for part in before.parts] if before else []
        crm.log.clear()
        self.answer = run(
            {
                "do": "copy-table",
                "database": given(crm),
                "table": table,
                "plan": {"columns": plan(columns), "key": "hs_object_id", "last": last, "parts": parts},
                "since": since,
            },
            lambda _: None,
        )
        self.parts = self.answer.get("copied", {}).get("parts", [])

    def where(self, part: int) -> str:
        if self.parts[part]["size"] is None:
            assert self.before
            return self.before.where(part)
        return f"/{self.name}/{part}"

    def at(self, part: int) -> bytes:
        return self.files[self.where(part)]

    def rows(self) -> list[tuple[Any, ...]]:
        tables = [pq.read_table(io.BytesIO(b"".join(decrypt([self.at(i)], KEY)))) for i in range(len(self.parts))]
        return sorted(tuple(row.values()) for table in tables for row in table.to_pylist())


def fill(crm: Crm, many: int) -> None:
    for one in range(1, many + 1):
        crm.put("0-2", one, one % 60, name=f"Company {one}", plan="Basic" if one % 2 else "Premium", seats=str(one))


def test_the_four_kinds_are_tables(crm) -> None:
    fill(crm, 250)
    crm.put("0-3", 9, vip="true")
    crm.links["0-3", "0-2", 9] = [(7, None), (3, "Primary")]
    crm.links["0-3", "0-1", 9] = [(12, None), (5, "Billing contact")]
    found = look(crm)["found"]
    assert (found["kind"], found["can_write"], found["left_out"]) == ("hubspot", False, [])
    assert [(t["name"], t["rows"], t.get("about")) for t in found["tables"]] == [
        ("Companies", 250, None),
        ("Deals", 1, None),
        ("Contacts", 0, None),
        ("Tickets", 0, None),
    ]
    companies, deals = found["tables"][:2]
    # Without what is hidden or internal, what nobody uses, and what ChurnGrid itself has said
    assert {c["name"]: c["type"] for c in companies["columns"]} == {
        **{"hs_object_id": "id", "hs_lastmodifieddate": "date", "name": "text", "plan": "category"},
        **{"seats": "number", "vip": "yes_no"},
    }
    assert len(companies["first_rows"][0]) == 6
    assert deals["first_rows"] == [["9", at(0), "3", "5"]]
    assert [c["name"] for c in deals["columns"]][-2:] == ["Company ID", "Contact ID"]
    assert crm.lines == 1


def test_one_kind_that_may_not_be_read_is_left_out(crm) -> None:
    fill(crm, 3)
    crm.shut.add("0-5")
    found = look(crm)["found"]
    assert [t["name"] for t in found["tables"]] == ["Companies", "Deals", "Contacts"]
    assert found["left_out"] == [{"name": "Tickets", "why": "It could not be read, or not within ten seconds."}]
    crm.shut |= {"0-1", "0-2", "0-3"}
    assert look(crm) == {"failed": "nothing-readable"}


def test_there_can_be_more_properties_than_columns(crm) -> None:
    fill(crm, 3)
    crm.properties["0-2"] += [prop(f"own_{i}") for i in range(150)]
    crm.properties["0-2"] += [prop(f"hs_{i}", own=True) for i in range(200)]
    for i in range(200):
        crm.put("0-2", 1, **{f"hs_{i}": "x"})
        crm.put("0-2", 2, **{f"hs_{i}": "x"} if i == 199 else {})
    columns = [c["name"] for c in look(crm)["found"]["tables"][0]["columns"]]
    assert len(columns) == 200
    # HubSpot's own that hold most, and every one that somebody made
    assert {"name", "hs_199", "own_0", "own_149"} <= set(columns)
    crm.properties["0-2"] += [prop(f"own_{i}") for i in range(150, 300)]
    assert look(crm)["found"]["left_out"][0]["why"] == "It has 304 columns, and the limit is 200."


def test_only_what_changed_is_read_again(crm, storage) -> None:  # noqa: F811
    fill(crm, 2150)
    first = Made(crm, storage, "one")
    assert (first.answer["whole"], first.answer["asked"], len(first.rows())) == (True, 2150, 2150)
    assert first.answer["mark"] == {"column": "hs_lastmodifieddate", "until": at(59)}
    for one in range(1, 2151):
        crm.put("0-2", one, -9 * 60)
    crm.put("0-2", 2150, 59)
    first = Made(crm, storage, "two")

    for one in range(100, 550):
        crm.put("0-2", one, 100, seats="0")
    crm.put("0-2", 5000, 100, plan="Basic", seats="7")
    second = Made(crm, storage, "three", first)
    assert (second.answer["whole"], second.answer["asked"]) == (False, 452)
    assert len(second.rows()) == 2151
    assert ("5000", "Basic", 7.0) in second.rows()
    assert ("549", "Basic", 0.0) in second.rows()


def test_it_leaves_room_for_other_apps(crm, storage) -> None:  # noqa: F811
    fill(crm, 2150)
    Made(crm, storage, "one")
    calls = [when for _, when in crm.log]
    searches = [when for path, when in crm.log if path.endswith("/search")]
    # HubSpot allows 110 in ten seconds, and 5 searches in one for all the apps of an account together
    assert len(calls) > 40
    assert all(late - early > 6 for early, late in zip(calls, calls[45:], strict=False))
    assert all(late - early > 0.95 for early, late in zip(searches, searches[2:], strict=False))


def test_a_record_made_while_the_changes_are_read_comes_the_next_time(crm, storage, monkeypatch) -> None:  # noqa: F811
    fill(crm, 40)
    for one in range(1, 41):
        crm.put("0-2", one, -9 * 60)
    crm.put("0-2", 40, 59)
    first = Made(crm, storage, "one")
    crm.put("0-2", 7, 0, plan="Gone up")
    answer = crm.answer

    def busy(path: str, query: Any, body: Any) -> Any:
        said = answer(path, query, body)
        # After they were counted, and before the changed ones are asked for
        if path.endswith("/search") and body["filterGroups"]:
            crm.put("0-2", 41, 100, plan="New")
        return said

    monkeypatch.setattr(crm, "answer", busy)
    second = Made(crm, storage, "two", first)
    assert (second.answer["whole"], second.answer["asked"], len(second.rows())) == (False, 2, 40)
    third = Made(crm, storage, "three", second)
    assert (third.answer["whole"], third.answer["asked"], len(third.rows())) == (False, 3, 41)


def test_a_removed_record_is_noticed(crm, storage) -> None:  # noqa: F811
    fill(crm, 40)
    first = Made(crm, storage, "one")
    for one in range(1, 41):
        crm.put("0-2", one, -9 * 60)
    crm.put("0-2", 40, 59)
    first = Made(crm, storage, "two", first)
    del crm.records["0-2"][7]
    second = Made(crm, storage, "three", first)
    assert (second.answer["whole"], len(second.rows())) == (True, 39)


def test_more_than_a_search_can_give(crm) -> None:
    fill(crm, 10_450)
    with hubspot.HubSpot(hubspot.DatabasePass.model_validate(given(crm)), 60) as db:
        table = next(t for t in db.tables() if t.name == "Companies")
        rows: list[Any] = []
        changed = table.changed
        assert changed
        db.since(table, table.columns[:1], changed, at(0), lambda b: rows.extend(b[0].to_pylist()), hubspot.Notes())
    assert len(rows) == len(set(rows)) == 10_450


def test_many_long_names_do_not_go_into_an_address(crm, storage) -> None:  # noqa: F811
    fill(crm, 120)
    names = [f"a_property_with_a_name_that_is_really_very_long_{i}" for i in range(150)]
    crm.properties["0-2"] += [prop(name) for name in names]
    crm.put("0-2", 3, **{names[149]: "here"})
    made = Made(crm, storage, "one", columns={"hs_object_id": "id", **dict.fromkeys(names, "text")})
    assert next(row for row in made.rows() if row[0] == "3")[-1] == "here"
    assert len(made.rows()) == 120


def test_a_new_property_is_told_of_once_it_is_used(crm, storage) -> None:  # noqa: F811
    fill(crm, 5)
    known = {**COLUMNS, "hs_lastmodifieddate": "date", "name": "text", "vip": "yes_no"}
    assert Made(crm, storage, "one", columns=known).answer["shape"] == {"missing": [], "added": []}
    crm.properties["0-2"] += [prop("region")]
    crm.put("0-2", 1, hs_never_used="4", region="North")
    added = Made(crm, storage, "two", columns=known).answer["shape"]["added"]
    assert [c["name"] for c in added] == ["region", "hs_never_used"]
    crm.properties["0-2"] = [p for p in crm.properties["0-2"] if p["name"] != "plan"]
    assert Made(crm, storage, "three", columns=known).answer["shape"]["missing"] == ["plan"]


def test_what_was_copied_does_not_seem_to_be_gone_among_many_others(crm) -> None:
    fill(crm, 3)
    crm.properties["0-2"] = [
        *(prop(f"hs_{i}", own=True) for i in range(220)),
        *(prop(f"own_{i}") for i in range(250)),
        *crm.properties["0-2"],
    ]
    asked = {
        **{"do": "compare-table", "database": given(crm), "table": "Companies"},
        **{"plan": plan({**COLUMNS, "region": "text"}), "key": "hs_object_id", "last": []},
    }
    columns = [c["name"] for c in run(asked, lambda _: None)["found"]["columns"]]
    assert len(columns) == 200
    assert {*COLUMNS, "own_0"} <= set(columns)
    assert not any(name.startswith("hs_") and name != "hs_object_id" for name in columns)


def test_choices_that_are_written_as_numbers_stay_choices(crm) -> None:
    crm.properties["0-5"] += [prop("hs_pipeline_stage", "enumeration", True)]
    for one in range(1, 200):
        crm.put("0-5", one, hs_pipeline_stage=str(1 + one % 4))
    tickets = look(crm)["found"]["tables"][3]
    assert {c["name"]: c["type"] for c in tickets["columns"]}["hs_pipeline_stage"] == "category"


def test_a_line_that_breaks_during_a_sample_does_not_end_with_it(crm) -> None:
    fill(crm, 3)
    with hubspot.HubSpot(hubspot.DatabasePass.model_validate(given(crm)), 60) as db:
        table = next(t for t in db.tables() if t.name == "Companies")
        crm.wrong = [(0, {})]
        assert db.sample(table, seconds=2)
        assert db.count(table) == 3
        assert crm.lines == 2
        assert db._http
        assert db._http.sock.ends == db._ends


def test_it_waits_when_hubspot_asks_for_it(crm) -> None:
    fill(crm, 3)
    crm.wrong = [(429, {"retry-after": "7"}), (503, {}), (0, {}), (477, {})]
    assert len(look(crm)["found"]["tables"]) == 4
    waited = [round(s) for s in crm.slept if s > 0.6]
    assert waited == [7, 3, 10, 10]
    assert crm.lines == 2


@pytest.mark.parametrize(
    ("status", "problem"),
    [(401, "not-connected"), (429, "too-many-connections"), (500, "busy"), (0, "broken-off"), (400, "broken-off")],
)
def test_what_goes_wrong_has_a_name(crm, status, problem) -> None:
    crm.wrong = [(status, {})] * 9
    assert look(crm) == {"failed": problem}


@pytest.mark.parametrize(("status", "problem"), [(429, "too-many-connections"), (503, "busy")])
def test_a_busy_hubspot_is_not_one_that_may_not_be_read(crm, status, problem) -> None:
    fill(crm, 3)
    crm.searches = status
    assert look(crm) == {"failed": problem}


def test_a_copy_waits_longer_than_the_sample_that_it_takes_first(crm, storage) -> None:  # noqa: F811
    fill(crm, 3)
    crm.searches, crm.tired = 429, crm.now() + 12
    made = Made(crm, storage, "one")
    assert (len(made.rows()), made.answer["shape"]["added"]) == (3, [])


@pytest.mark.parametrize(("seconds", "found"), [(0.1, 4), (1.6, 3), (11, 0)])
def test_a_slow_hubspot_is_not_one_that_cannot_be_reached(crm, monkeypatch, seconds, found) -> None:
    fill(crm, 3)
    for kind, many in ("0-1", 1), ("0-3", 500), ("0-5", 1):
        for one in range(1, many + 1):
            crm.put(kind, one)
    answer = crm.answer

    def slow(path: str, query: Any, body: Any) -> Any:
        crm.ahead += seconds
        return answer(path, query, body)

    monkeypatch.setattr(crm, "answer", slow)
    said = look(crm)
    assert len(said["found"]["tables"]) == found if found else said == {"failed": "busy"}


def test_records_out_of_order_are_not_taken_for_all_of_them(crm, storage, monkeypatch) -> None:  # noqa: F811
    fill(crm, 40)
    for one in range(1, 41):
        crm.put("0-2", one, -9 * 60)
    for one in (9, 10):
        crm.put("0-2", one, 59)
    first = Made(crm, storage, "one")
    answer = crm.answer

    def as_text(path: str, query: Any, body: Any) -> Any:
        said = answer(path, query, body)
        return {**said, "results": sorted(said["results"], key=lambda r: r["id"])} if "/search" in path else said

    monkeypatch.setattr(crm, "answer", as_text)
    assert Made(crm, storage, "two", first).answer == {"failed": "broken-off"}


def test_it_stops_in_time(crm, storage, monkeypatch) -> None:  # noqa: F811
    fill(crm, 300)
    answer = crm.answer

    def slow(path: str, query: Any, body: Any) -> Any:
        if path.endswith("/objects/2026-09/0-2"):
            crm.ahead += 800
        return answer(path, query, body)

    monkeypatch.setattr(crm, "answer", slow)
    refused = Made(crm, storage, "one", columns={**COLUMNS, "name": "text", "vip": "yes_no"}).answer["refused"]
    assert refused["title"] == "There is more in this table than ChurnGrid can read in one go"
