"""Files in a bucket. The service is a stand-in here. A real one is asked in `packages/sources/test/s3.test.ts`."""

import base64
import hashlib
import hmac
import io
import json
import ssl
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

import pyarrow.parquet as pq
import pytest
from churngrid_contract.models import DatabasePass
from churngrid_service.sealed import decrypt
from files import KEY, START, sheet, workbook
from test_copying import plan
from test_database import HOST, PASSWORD, certificate  # noqa: F401
from test_jobs import storage  # noqa: F401

from churngrid_reader import copying, s3
from churngrid_reader.copying import MOST_PARTS
from churngrid_reader.jobs import run

ERROR = "<?xml version='1.0'?><Error><Code>{}</Code><Message>Password " + PASSWORD + "</Message></Error>"


class Shop(ThreadingHTTPServer):
    """A bucket called `fernhill-exports`, behind a stand-in for the guard."""

    daemon_threads = True

    def __init__(self, tls: ssl.SSLContext) -> None:
        super().__init__(("127.0.0.1", 0), Asked)
        self.tls = tls
        self.files: dict[str, tuple[bytes, str]] = {}
        self.wrong: tuple[int, bytes] | None = None
        self.page = 2
        self.shut: dict[str, str] = {}
        self.log: list[tuple[str, dict[str, str]]] = []

    def put(self, key: str, contents: bytes | str, minute: int = 0) -> None:
        contents = contents.encode() if isinstance(contents, str) else contents
        self.files[key] = (contents, f"2026-03-01T10:{minute:02}:00.000Z")

    def finish_request(self, request: Any, client: Any) -> None:
        asked = b""
        while not asked.endswith(b"\r\n\r\n"):
            asked += request.recv(1)
        assert asked.startswith(f"CONNECT {HOST}:443 HTTP/1.1".encode())
        request.sendall(b"HTTP/1.1 200 Connected\r\n\r\n")
        with self.tls.wrap_socket(request, server_side=True) as line:
            super().finish_request(line, client)  # type: ignore[arg-type]

    def handle_error(self, *_: object) -> None:
        """The reader hangs up on whatever makes no sense."""


class Asked(BaseHTTPRequestHandler):
    server: Shop

    def log_message(self, *_: object) -> None: ...

    def _say(self, status: int, body: bytes) -> None:
        self.send_response(status)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        url, heard = urlsplit(self.path), {name.lower(): value for name, value in self.headers.items()}
        self.server.log.append((self.path, heard))
        assert PASSWORD not in str(heard)
        if self.server.wrong:
            return self._say(*self.server.wrong)
        key = unquote(url.path.removeprefix("/fernhill-exports").removeprefix("/"))
        if key in self.server.shut:
            return self._say(403, ERROR.format(self.server.shut[key]).encode())
        if key:
            contents, _ = self.server.files[key]
            same = heard["if-match"] == self._tag(contents)
            return self._say(200 if same else 412, contents if same else b"")
        asked = {name: value[0] for name, value in parse_qs(url.query).items()}
        keys = sorted(k for k in self.server.files if k.startswith(asked.get("prefix", "")))
        first = int(asked.get("continuation-token", 0))
        more = first + self.server.page < len(keys)
        rows = "".join(
            f"<Contents><Key>{k.replace('&', '&amp;')}</Key><LastModified>{self.server.files[k][1]}</LastModified>"
            f"<ETag>{self._tag(self.server.files[k][0])}</ETag><Size>{len(self.server.files[k][0])}</Size></Contents>"
            for k in keys[first : first + self.server.page]
        )
        after = f"<NextContinuationToken>{first + self.server.page}</NextContinuationToken>" if more else ""
        self._say(
            200,
            f'<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>{str(more).lower()}'
            f"</IsTruncated>{rows}{after}</ListBucketResult>".encode(),
        )

    def _tag(self, contents: bytes) -> str:
        return f'"{hashlib.md5(contents, usedforsecurity=False).hexdigest()}"'


@pytest.fixture
def shop(certificate):  # noqa: F811
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(certificate[1])
    server = Shop(tls)
    server.authority = certificate[0]  # type: ignore[attr-defined]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def given(shop: Shop, folder: str = "crm/", session: str | None = None) -> dict[str, Any]:
    return {
        "kind": "s3",
        "host": HOST,
        "port": 443,
        "database": "fernhill-exports",
        "user": "AKIAMADEUP",
        "password": PASSWORD,
        "bucket": {"region": "eu-west-2", "folder": folder, "session": session},
        "authority": shop.authority,  # type: ignore[attr-defined]
        "guard": f"http://127.0.0.1:{shop.server_address[1]}",
        "token": "made-up",
    }


def look(shop: Shop, **more: Any) -> dict[str, Any]:
    return run({"do": "connect", "database": given(shop, **more)}, lambda _: None)


COLUMNS = {"id": "id", "plan": "category", "seats": "number"}


class Made:
    def __init__(
        self, shop: Shop, place: Any, name: str, table: str, before: "Made | None" = None, blocked: Any = None
    ) -> None:
        self.files, url = place
        self.name, self.before = name, before
        lock, start = base64.b64encode(KEY).decode(), base64.b64encode(START).decode()
        once = {"if-none-match": "*"}
        parts = [{"url": f"{url}/{name}/{i}", "key": lock, "start": start, "headers": once} for i in range(MOST_PARTS)]
        since, last = None, []
        if before and before.mark:
            sizes = [len(b"".join(decrypt([before.at(i)], KEY))) for i in range(len(before.parts))]
            since = {
                "mark": before.mark,
                **{what: before.answer["copied"][what] for what in ("blocked", "alike")},
                "parts": [
                    {"url": f"{url}{before.where(i)}", "key": lock, "size": size, "headers": {}}
                    for i, size in enumerate(sizes)
                ],
            }
            last = [part["fingerprint"] for part in before.parts]
        self.answer = run(
            {
                "do": "copy-table",
                "database": given(shop),
                "table": table,
                "plan": {"columns": plan(COLUMNS), "key": "id", "last": last, "parts": parts, "blocked": blocked},
                "since": since,
            },
            lambda _: None,
        )
        self.mark = self.answer.get("mark")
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


def test_it_signs_as_amazon_describes_it() -> None:
    # Their own example, "GET Object" in "Signature Calculations for the Authorization Header"
    made = DatabasePass.model_validate(
        {
            **{"kind": "s3", "host": "examplebucket.s3.amazonaws.com", "port": 443, "database": "examplebucket"},
            **{"user": "AKIAIOSFODNN7EXAMPLE", "password": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"},
            **{"authority": None, "guard": "http://127.0.0.1:1", "token": "made-up"},
            "bucket": {"region": "us-east-1", "folder": "", "session": None},
        }
    )
    headers = {
        "host": "examplebucket.s3.amazonaws.com",
        "range": "bytes=0-9",
        "x-amz-content-sha256": hashlib.sha256().hexdigest(),
        "x-amz-date": "20130524T000000Z",
    }
    said = s3.signature(made, "/test.txt", "", headers)
    assert said.endswith("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")


def test_a_folder_is_looked_at(shop) -> None:
    shop.put("crm/clients.csv", "id,plan,seats\nC-1,Basic,4\nC-2,Premium,9\n")
    shop.put("crm/invoices/2026-01.csv", "no,amount\n1,100\n2,200\n")
    shop.put("crm/invoices/2026/02 & later.csv", "no,amount\n3,300\n4,400\n", 5)
    shop.put("crm/book.xlsx", workbook({"One": sheet([["a", "b"], [1, 2]]), "Two": sheet([["c", "d"], [3, 4]])}))
    shop.put("crm/broken.parquet", b"PAR1 not really")
    shop.put("crm/photo.jpg", b"x")
    shop.put("crm/invoices/_SUCCESS", b"x")
    shop.put("crm/invoices/.hidden/a.csv", b"x")
    shop.put("elsewhere/secret.csv", b"x")
    found = look(shop, session="lent-for-an-hour")["found"]
    assert found["kind"] == "s3"
    assert [(t["name"], t["rows"], t.get("about")) for t in found["tables"]] == [
        ("book.xlsx", 1, None),
        ("clients.csv", 2, None),
        ("invoices", 4, True),
    ]
    assert found["tables"][2]["first_rows"] == [["3", "300"], ["4", "400"]]
    assert {entry["name"]: entry["why"] for entry in found["left_out"]} == {
        "photo.jpg": "It is of a kind that ChurnGrid does not read.",
        "Every sheet but the first of book.xlsx": "Only the first sheet of a workbook is read.",
        "broken.parquet": found["left_out"][-1]["why"],
    }
    assert all(heard["x-amz-security-token"] == "lent-for-an-hour" for _, heard in shop.log)
    assert "x-amz-security-token" in shop.log[0][1]["authorization"]


def test_only_new_files_are_read(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients/1.csv", "id,plan,seats\nC-1,Basic,4\nC-2,Premium,9\n", 1)
    shop.put("crm/clients/2.csv", "id,plan,seats\nC-3,Basic,1\n", 2)
    first = Made(shop, storage, "one", "clients")
    assert (first.answer["whole"], first.answer["asked"], len(first.rows())) == (True, 3, 3)

    shop.log.clear()
    again = Made(shop, storage, "two", "clients", first)
    assert (again.answer["whole"], again.answer["asked"]) == (False, 0)
    assert [part["size"] for part in again.parts] == [None]
    assert all("list-type" in path for path, _ in shop.log)

    shop.put("crm/clients/3.csv", "id,plan,seats\nC-4,Basic,2\n", 3)
    third = Made(shop, storage, "three", "clients", first)
    assert (third.answer["whole"], third.answer["asked"], third.answer["copied"]["rows"]) == (False, 1, 4)
    assert third.parts[0]["fingerprint"] == Made(shop, storage, "four", "clients").parts[0]["fingerprint"]

    # One that was replaced, one that came late under an earlier moment, and one that went: everything is read again
    shop.put("crm/clients/1.csv", "id,plan,seats\nC-1,Premium,4\n", 4)
    assert Made(shop, storage, "five", "clients", third).rows() == [
        ("C-1", "Premium", 4.0),
        ("C-3", "Basic", 1.0),
        ("C-4", "Basic", 2.0),
    ]
    late = Made(shop, storage, "six", "clients")
    shop.put("crm/clients/0.csv", "id,plan,seats\nC-0,Basic,0\n", 1)
    assert Made(shop, storage, "seven", "clients", late).answer["whole"] is True
    del shop.files["crm/clients/3.csv"]
    assert len(Made(shop, storage, "eight", "clients", late).rows()) == 3


def test_the_newest_file_says_which_columns_there_are(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients/1.csv", "id,plan,seats\nC-1,Basic,4\nC-2,Basic,5\n", 1)
    shop.put("crm/clients/2.csv", "id,plan,places\nC-1,Basic,4\nC-2,Basic,5\n", 2)
    made = Made(shop, storage, "one", "clients")
    assert made.answer["shape"]["missing"] == ["seats"]
    assert [column["name"] for column in made.answer["shape"]["added"]] == ["places"]
    assert not any(path.startswith("/one") for path in storage[0])
    asked = {"do": "compare-table", "database": given(shop), "table": "clients", "plan": plan(COLUMNS), "key": "id"}
    found = run({**asked, "last": []}, lambda _: None)["found"]
    assert sorted(column["name"] for column in found["columns"]) == ["id", "places", "plan"]


def test_what_is_left_out_has_a_reason(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients/_1.csv", "id,plan,seats\nC-1,Basic,4\n")
    shop.put("crm/calls/1.csv", "id,plan,seats\nC-1,Basic,4\n", 1)
    shop.put("crm/calls/2.csv.gz", b"x", 2)
    shop.put("crm/twice/1.csv", "a,b\n1,2\n")
    shop.put("crm/twice\u200b/1.csv", "a,b\n1,2\n")
    shop.put("crm/old.csv", "a,b\n1,2\n")
    shop.put("crm/theirs/a.csv", "a,b\n1,2\n")
    shop.shut = {"crm/old.csv": "InvalidObjectState", "crm/theirs/a.csv": "AccessDenied"}
    found = look(shop)["found"]
    assert [t["name"] for t in found["tables"]] == ["clients"]
    assert {entry["name"]: entry["why"] for entry in found["left_out"]} == {
        "calls": "“2.csv.gz” is of a kind that ChurnGrid does not read.",
        "twice": "Two folders or files look as if both were called “twice”.",
        "old.csv": "This file is in an archive.",
        "theirs": "ChurnGrid may not open this file.",
    }
    # A copy says the same. It is never made of the files that are left
    assert "2.csv.gz" in Made(shop, storage, "one", "calls").answer["refused"]["title"]
    assert "“theirs/a.csv”" in Made(shop, storage, "two", "theirs").answer["refused"]["text"]
    shop.files = {key: file for key, file in shop.files.items() if "theirs" in key}
    assert look(shop) == {"failed": "may-not-read"}


def test_a_file_without_rows_is_no_trouble_among_others(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients/1.csv", "id,plan,seats\nC-1,Basic,4\n", 1)
    shop.put("crm/clients/2.csv", "id,plan\n", 2)
    assert look(shop)["found"]["tables"][0]["name"] == "clients"
    made = Made(shop, storage, "one", "clients")
    assert made.rows() == [("C-1", "Basic", 4.0)]
    asked = {"do": "compare-table", "database": given(shop), "table": "clients", "plan": plan(COLUMNS), "key": "id"}
    assert len(run({**asked, "last": []}, lambda _: None)["found"]["columns"]) == 3
    shop.put("crm/clients/3.csv", "id,plan\n", 3)
    after = Made(shop, storage, "two", "clients", made).answer
    assert (after["whole"], after["asked"], after["copied"]["rows"], after.get("shape")) == (False, 0, 1, None)
    del shop.files["crm/clients/1.csv"]
    assert Made(shop, storage, "three", "clients").answer["refused"]["title"] == "There are no rows under the headings"


def test_a_file_that_belongs_to_no_table_stops_it(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients/1.csv", "id,plan,seats\nC-1,Basic,4\n", 2)
    shop.put("crm/clients/README.txt", "Written every night\nby the exporter\nat two\n", 1)
    assert "“README.txt” has none" in Made(shop, storage, "one", "clients").answer["refused"]["title"]
    del shop.files["crm/clients/README.txt"]
    for name in ("0002_part_00", "part.001"):
        shop.put(f"crm/clients/{name}", "C-2,Basic,4\n")
        assert name in Made(shop, storage, "two", "clients").answer["refused"]["title"]
        del shop.files[f"crm/clients/{name}"]
    shop.put("crm/clients", "id,plan,seats\nC-1,Basic,4\n")
    shop.put("crm/clients.csv", "id\n1\n")
    shop.put("crm/clients.csv/part-0.csv", "id\n1\n")
    assert "Two folders or files" in Made(shop, storage, "three", "clients.csv").answer["refused"]["title"]
    assert len(Made(shop, storage, "four", "clients").rows()) == 1


def test_rows_that_were_left_out_are_still_counted_when_only_new_files_are_read(shop, storage) -> None:  # noqa: F811
    def hashed(value: str) -> str:
        return hmac.new(KEY, value.encode(), "sha256").hexdigest()

    column = {"column": "id", "exact": [hashed("C-01")], "tidy": [], "near": [hashed("c1")], "allowed": []}
    blocked = {"key": base64.b64encode(KEY).decode(), "columns": [column]}
    shop.put("crm/clients/1.csv", "id,plan,seats\nC-01,Basic,4\nC-1,Basic,9\nC-2,Basic,9\n", 1)
    first = Made(shop, storage, "one", "clients", blocked=blocked)
    shop.put("crm/clients/2.csv", "id,plan,seats\nC-3,Basic,1\nc 1,Basic,1\n", 2)
    second = Made(shop, storage, "two", "clients", first, blocked)
    assert second.answer["whole"] is False
    said = [[made.answer["copied"][what] for what in ("rows", "blocked", "alike")] for made in (first, second)]
    assert said == [[1, 2, 1], [2, 3, 2]]


def test_only_the_first_sheet_is_read_even_when_it_has_no_rows(shop, storage) -> None:  # noqa: F811
    head = ["id", "plan", "seats"]
    left = sheet([head, ["C-9", "Basic", 1]])
    shop.put("crm/clients.xlsx", workbook({"New": sheet([head]), "Left": left}))
    assert "no rows" in Made(shop, storage, "one", "clients.xlsx").answer["refused"]["title"]
    assert look(shop) == {"failed": "nothing-readable"}


def test_a_name_that_json_leaves_out_is_not_a_column_that_has_gone(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients/1.jsonl", '{"id": "C-1", "plan": "Basic", "seats": 4}\n', 1)
    shop.put("crm/clients/2.jsonl", '{"id": "C-2", "plan": "Basic"}\n', 2)
    first = Made(shop, storage, "one", "clients")
    assert first.rows() == [("C-1", "Basic", 4.0), ("C-2", "Basic", None)]
    shop.put("crm/clients/3.jsonl", '{"id": "C-3", "plan": "Basic"}\n', 3)
    third = Made(shop, storage, "two", "clients", first).answer
    assert (third["whole"], third["asked"], third["copied"]["rows"]) == (False, 1, 3)
    shop.put("crm/clients/manifest.json", '{"files": 3}\n', 4)
    assert "“manifest.json” has none" in Made(shop, storage, "four", "clients", first).answer["refused"]["title"]
    del shop.files["crm/clients/manifest.json"], shop.files["crm/clients/1.jsonl"]
    assert Made(shop, storage, "three", "clients").answer["shape"]["missing"] == ["seats"]


def test_trouble_of_our_own_is_not_blamed_on_the_service(shop, monkeypatch) -> None:
    def full(*_: object) -> None:
        raise OSError("No space left on device")

    shop.put("crm/clients.csv", "id,plan\nC-1,Basic\n")
    monkeypatch.setattr(s3.tempfile, "TemporaryFile", full)
    with pytest.raises(OSError, match="No space"):
        look(shop)


def test_only_the_newest_file_brings_new_columns(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients/1.csv", "id,plan,seats,gone\nC-1,Basic,4,x\nC-2,Basic,4,y\n", 1)
    shop.put("crm/clients/2.csv", "id,plan,seats,new\nC-3,Basic,4,x\nC-4,Basic,4,y\n", 2)
    first = Made(shop, storage, "one", "clients")
    assert [column["name"] for column in first.answer["shape"]["added"]] == ["new"]
    # Nothing was read, so nothing is said about columns, and what was noted stays
    assert "shape" not in Made(shop, storage, "two", "clients", first).answer


def test_values_that_did_not_fit_are_counted_again_each_time(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients.csv", "id,plan,seats\nC-1,Basic,many\nC-2,Basic,5\n", 1)
    made = Made(shop, storage, "one", "clients.csv")
    assert made.answer["copied"]["misfits"] == [{"column": "seats", "count": 1}]
    assert made.mark is None


def test_what_is_gone_or_cannot_be_read_is_said(shop, storage) -> None:  # noqa: F811
    shop.put("crm/clients.csv", "id,plan,seats\nC-1,Basic,4\n")
    assert "clients.xlsx" in Made(shop, storage, "one", "clients.xlsx").answer["refused"]["title"]
    shop.put("crm/bad/1.parquet", b"PAR1 not really")
    assert "“bad/1.parquet”" in Made(shop, storage, "two", "bad").answer["refused"]["text"]


@pytest.mark.parametrize(
    ("status", "body", "failed"),
    [
        *[
            (403, ERROR.format(code), "sign-in-refused")
            for code in ("InvalidAccessKeyId", "SignatureDoesNotMatch", "InvalidToken")
        ],
        (403, ERROR.format("AccessDenied"), "may-not-read"),
        (404, ERROR.format("NoSuchBucket"), "no-such-database"),
        (301, ERROR.format("PermanentRedirect"), "wrong-region"),
        (400, ERROR.format("AuthorizationHeaderMalformed"), "wrong-region"),
        (503, ERROR.format("SlowDown"), "too-many-connections"),
        (429, "", "too-many-connections"),
        (302, "", "broken-off"),
        (404, "<html>Not found</html>", "broken-off"),
        (200, "<html>Welcome", "broken-off"),
        (200, "x" * (s3.LARGEST_LIST + 1), "broken-off"),
        (200, '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa">]><ListBucketResult>&a;</ListBucketResult>', "broken-off"),
        (200, "<ListBucketResult/>", "nothing-readable"),
        *[
            (200, f"<R><Contents><Key>{key}</Key><Size>{size}</Size></Contents></R>", "broken-off")
            for key, size in (
                ("crm/a.csv", "many"),
                ("crm/a.csv", "-1"),
                ("crm/a.csv", 2**60),
                ("crm/" + "a" * 1025, 1),
            )
        ],
        # Half a list
        (200, "<R><IsTruncated>true</IsTruncated></R>", "broken-off"),
        # A list that has no end
        (
            200,
            "<R><IsTruncated>true</IsTruncated><NextContinuationToken>again</NextContinuationToken></R>",
            "too-many-files",
        ),
    ],
)
def test_a_failure_has_a_name_and_never_the_words_of_the_service(shop, status, body, failed) -> None:
    shop.wrong = (status, body.encode())
    started = time.monotonic()
    said = look(shop)
    assert said == {"failed": failed}
    assert PASSWORD not in json.dumps(said)
    assert time.monotonic() - started < 10


def test_there_is_a_most_of_everything(shop, monkeypatch) -> None:
    monkeypatch.setattr(s3, "FILES", 2)
    for i in range(3):
        shop.put(f"crm/{i}.csv", "a,b\n1,2\n")
    shop.page = 10
    assert look(shop) == {"failed": "too-many-files"}
    monkeypatch.setattr(s3, "TOGETHER", 1)
    shop.files = {"crm/many/1.csv": (b"a,b\n1,2\n", ""), "crm/many/2.csv": (b"a,b\n1,2\n", "")}
    asked = {"do": "compare-table", "database": given(shop), "table": "many", "plan": plan(COLUMNS), "key": "id"}
    said = run({**asked, "last": []}, lambda _: None)
    assert "more than 1 files" in said["refused"]["title"]


def test_a_file_that_unpacks_to_far_more_is_stopped(shop, storage, monkeypatch) -> None:  # noqa: F811
    monkeypatch.setattr(copying, "HELD", 1000)
    monkeypatch.setattr(copying, "LARGEST_TABLE", 50_000)
    shop.put("crm/clients.csv", "id,plan,seats\n" + "C-1,Basic,4\n" * 5000)
    assert Made(shop, storage, "one", "clients.csv").answer["refused"]["title"] == "This table is too large"


def test_a_file_of_another_length_than_the_list_says_is_not_taken(shop, monkeypatch) -> None:
    shop.put("crm/clients.csv", "id,plan\nC-1,Basic\n")
    real = Asked._say
    monkeypatch.setattr(Asked, "_say", lambda self, status, body: real(self, status, body.replace(b"Basic", b"Basics")))
    assert look(shop) == {"failed": "broken-off"}


def test_a_file_that_is_not_the_one_in_the_list_is_left_for_next_time(shop, monkeypatch) -> None:
    shop.put("crm/clients.csv", "id,plan\nC-1,Basic\n")
    real = Asked._tag
    monkeypatch.setattr(Asked, "_tag", lambda self, contents: real(self, contents)[:-1] + str(len(shop.log)))
    assert look(shop) == {"failed": "broken-off"}
