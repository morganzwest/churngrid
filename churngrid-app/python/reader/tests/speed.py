"""How long a very large file takes, against the limits of the plan. No part of the checks: it needs a quiet machine and
some minutes, and only Linux says how much memory was used:

`node scripts/turn.mjs node scripts/reader-test.mjs -s tests/speed.py`"""

import base64
import json
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from churngrid_service.sealed import encrypt
from files import KEY, START

SIZE = 1_000_000_000
# The job in a process of its own, with the limits of an installation. It says how much memory it took itself, and the
# program that it shuts in
JOB = """
import json, resource, sys
from churngrid_reader.jobs import run
from churngrid_service.work import limit
limit(4 * 1024**3, 3600)
copied = run(json.load(sys.stdin), lambda _: None)["copied"]
used = [resource.getrusage(who).ru_maxrss * 1024 for who in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN)]
print(json.dumps({"rows": copied["rows"], "misfits": copied["misfits"], "used": used}))
"""
KINDS = ["number", "category", "date", "yes_no"]


def value(kind: str, n: int) -> str:
    match kind:
        case "number":
            return str(n * 31 % 10_000 / 4)
        case "category":
            return f"kind {n % 12}"
        case "date":
            return f"2025-{n % 12 + 1:02}-{n % 28 + 1:02}"
        case _:
            return "YN"[n % 2]


def rows(kinds: list[str]) -> Iterator[bytes]:
    """Made-up rows until there is a gigabyte. The records are all different, and the rest comes back after a while."""
    ends = [",".join(value(kind, n + c) for c, kind in enumerate(kinds)) for n in range(5_000)]
    piece = (",".join(["record_id", *(f"column_{c}" for c in range(len(kinds)))]) + "\n").encode()
    size = start = 0
    while size < SIZE:
        yield piece
        size += len(piece)
        piece = "".join(f"C-{start + n},{end}\n" for n, end in enumerate(ends)).encode()
        start += len(ends)


@pytest.mark.parametrize("columns", [5, 200])
def test_a_gigabyte(columns: int, tmp_path: Path) -> None:
    """NFR-4: read, typed and stored in under 5 minutes and never with more than 2 GB of memory. NFR-6: more than 20
    million rows, and 200 columns."""
    kinds = [KINDS[c % 4] for c in range(columns - 1)]
    size = 0

    def counted() -> Iterator[bytes]:
        nonlocal size
        for piece in rows(kinds):
            size += len(piece)
            yield piece

    sealed = tmp_path / "in"
    with sealed.open("wb") as file:
        for piece in encrypt(counted(), KEY, START):
            file.write(piece)

    class Storage(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("content-length", str(sealed.stat().st_size))
            self.end_headers()
            with sealed.open("rb") as file:
                shutil.copyfileobj(file, self.wfile)

        def do_PUT(self) -> None:
            with (tmp_path / self.path.strip("/")).open("wb") as file:
                file.write(self.rfile.read(int(self.headers["content-length"])))
            self.send_response(200)
            self.send_header("content-length", "0")
            self.end_headers()

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Storage)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"
    given = {"key": base64.b64encode(KEY).decode(), "headers": {}}
    parts = [{**given, "url": f"{url}/{n}", "start": base64.b64encode(START).decode()} for n in range(256)]
    plan = [{"name": "record_id", "type": "id"}, *({"name": f"column_{c}", "type": k} for c, k in enumerate(kinds))]
    asked = {
        "do": "copy",
        "file": {**given, "url": f"{url}/in", "size": size},
        "choices": {},
        "table": None,
        "plan": {
            "columns": [{**column, "writing": {}, "keep": True} for column in plan],
            "key": "record_id",
            "last": [],
            "parts": parts,
        },
    }
    started = time.monotonic()
    ran = subprocess.run([sys.executable, "-c", JOB], input=json.dumps(asked), capture_output=True, text=True)
    took = time.monotonic() - started
    server.shutdown()
    assert ran.returncode == 0, ran.stderr[-2000:]
    got = json.loads(ran.stdout)
    print(
        f"\n{size / 1e9:.2f} GB, {got['rows']:,} rows of {columns} columns: {took:.0f} s,"
        f" with at most {sum(got['used']) / 1e6:,.0f} MB"
    )
    assert got["misfits"] == []
    assert columns == 200 or got["rows"] >= 20_000_000
    assert took < 300
    assert sum(got["used"]) < 2e9
