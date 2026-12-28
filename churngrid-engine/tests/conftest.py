"""A small stand-in for object storage, and copies as the reader keeps them in it."""

import base64
import copy
import io
import os
import threading
import zlib
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import polars as pl
import pytest
from churngrid_service.sealed import MAGIC, encrypt
from golden import frame

KEY = os.urandom(32)
START = MAGIC + os.urandom(36)


class Storage:
    def __init__(self, url: str, files: dict[str, bytes]) -> None:
        self.url = url
        self.files = files

    def given(self, name: str, size: int | None = None) -> dict[str, Any]:
        """A pass to read a file of this size, or to write one."""
        start = {"start": base64.b64encode(START).decode()} if size is None else {"size": size}
        key = base64.b64encode(KEY).decode()
        return {"url": f"{self.url}/{name}", "key": key, "headers": {}, **start}

    def sealed(self, contents: bytes) -> bytes:
        return b"".join(encrypt([contents], KEY, START))

    def put(self, name: str, rows: pl.DataFrame) -> dict[str, Any]:
        held = io.BytesIO()
        rows.write_parquet(held)
        self.files[f"/{name}"] = self.sealed(held.getvalue())
        return self.given(name, len(held.getvalue()))

    def copy(self, name: str, rows: pl.DataFrame, by: str, parts: int = 3) -> list[dict[str, Any]]:
        """In parts by ID, each sorted, so that rows arrive in another order than the source had them."""
        part = pl.Series([zlib.crc32((value or "").encode()) % parts for value in rows[by]])
        return [
            self.put(f"{name}-{i}", rows.filter(part == i).sort(by, maintain_order=True))
            for i in range(parts)
        ]

    def prepared(self, case: dict[str, Any], **changed: Any) -> dict[str, Any]:
        """The `data` of a message, about one of the prototype's companies."""
        by = {j["table"]: j["column"] for j in case["map"]["joins"]}
        tables = [
            {
                "table": t["table"],
                "name": t["name"],
                "columns": t["columns"],
                "copies": [
                    {
                        "taken": case["today"],
                        "parts": self.copy(t["table"], frame(t), by.get(t["table"], case["map"]["id"])),
                    }
                ],
            }
            for t in case["tables"]
        ]
        given = {key: copy.deepcopy(case[key]) for key in ("today", "horizon", "map", "recipe", "names")}
        return {**given, "tables": tables, **changed}


@pytest.fixture
def storage() -> Iterator[Storage]:
    files: dict[str, bytes] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("content-length", str(len(files[self.path])))
            self.end_headers()
            self.wfile.write(files[self.path])

        def do_PUT(self) -> None:
            files[self.path] = self.rfile.read(int(self.headers["content-length"]))
            self.send_response(200)
            self.send_header("content-length", "0")
            self.end_headers()

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield Storage(f"http://127.0.0.1:{server.server_port}", files)
    server.shutdown()
