"""The job as the app asks for it, with a small stand-in for storage."""

import base64
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from churngrid_contract.models import LookResult
from churngrid_service.errors import CannotDoError
from churngrid_service.sealed import DamagedFileError, encrypt
from files import KEY, START

from churngrid_reader.jobs import run


@pytest.fixture
def storage() -> Iterator[tuple[dict[str, bytes], str]]:
    files: dict[str, bytes] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("content-length", str(len(files[self.path])))
            self.end_headers()
            self.wfile.write(files[self.path])

        def do_PUT(self) -> None:
            # Only erasing somebody puts a file in the place of another
            fresh = self.headers["if-none-match"] is None or self.path not in files
            assert self.headers["if-none-match"] in (None, "*")
            body = self.rfile.read(int(self.headers["content-length"]))
            if fresh:
                files[self.path] = body
            self.send_response(200 if fresh else 412)
            self.send_header("content-length", "0")
            self.end_headers()

        def log_message(self, *_: object) -> None:
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield files, f"http://127.0.0.1:{server.server_port}"
    server.shutdown()


def ask(storage: tuple[dict[str, bytes], str], contents: bytes, size: int | None = None, **choices: object) -> dict:
    files, url = storage
    files["/a"] = b"".join(encrypt([contents], KEY, START))
    given = {"url": f"{url}/a", "key": base64.b64encode(KEY).decode(), "size": size or len(contents), "headers": {}}
    return run({"do": "look", "file": given, "choices": choices}, lambda _: None)


def test_says_what_is_in_a_file(storage) -> None:
    got = ask(storage, b"id;email;fee\n1;a@b.example;5\n2;c@d.example;6;7\n3;;8\n")
    # Exactly what the contract allows, and it fits on one line
    assert LookResult.model_validate(json.loads(json.dumps(got))).found
    (table,) = got["found"]["tables"]
    assert (got["found"]["kind"], got["found"]["separator"], table["rows"], table["skipped_rows"]) == (
        "csv",
        ";",
        2,
        [3],
    )
    assert [(c["name"], c["type"], c["flag"]) for c in table["columns"]][1:] == [
        ("email", "category", "email"),
        ("fee", "number", None),
    ]
    assert table["first_rows"][1] == ["3", None, "8"]


def test_a_correction_changes_what_is_found(storage) -> None:
    got = ask(storage, b"id;name\n1;a\n2;b\n", separator=",")
    assert [c["name"] for c in got["found"]["tables"][0]["columns"]] == ["id;name"]


def test_a_refused_file_is_an_answer_and_not_a_failure(storage) -> None:
    got = ask(storage, b'id,name\n1,"open\n')
    assert got["refused"]["title"] == "A quotation mark is never closed"


def test_a_changed_file_is_our_fault(storage) -> None:
    with pytest.raises(DamagedFileError):
        ask(storage, b"id\n1\n", size=9)


def test_does_nothing_it_was_not_built_for(storage) -> None:
    with pytest.raises(CannotDoError):
        run({"do": "delete"}, lambda _: None)
