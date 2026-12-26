"""The sandbox itself, tried from the inside. Only Linux has one, so these run in a container (`scripts/reader-test.mjs`)."""

import json
import os
import subprocess
import sys
import time

import pytest
from files import Read

pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="only Linux can shut a program in")

TRIES = {
    "open a file": "open('/etc/passwd').read()",
    "write a file": "open('/tmp/x', 'w')",
    "list a folder": "os.listdir('/')",
    "connect": "socket.socket()",
    "start a program": "os.execv('/bin/sh', ['sh', '-c', 'true'])",
    "split in two": "os.fork()",
    "start a thread": "threading.Thread(target=print).start()",
    "look into another program": "libc_must(libc.ptrace(16, os.getppid(), 0, 0))",
    "stop another program": "os.kill(os.getppid(), 0)",
    "get its limits back": "resource.setrlimit(resource.RLIMIT_AS, (-1, -1))",
}
START = """
import ctypes, json, os, resource, socket, threading
from churngrid_reader.sandbox import close_down
libc = ctypes.CDLL(None, use_errno=True)
def libc_must(answer):
    if answer < 0: raise OSError(ctypes.get_errno(), 'no')
out = {'done': close_down(1 << 31, 20)}
for name, code in json.loads(%r).items():
    try:
        exec(code)
        out[name] = 'it worked'
    except (OSError, RuntimeError, ValueError) as error:
        out[name] = 'stopped'
os.write(1, json.dumps(out).encode())
"""


def test_nothing_but_reading_and_counting_is_possible() -> None:
    ran = subprocess.run([sys.executable, "-c", START % json.dumps(TRIES)], capture_output=True, text=True, timeout=30)
    assert json.loads(ran.stdout) == {"done": True, **dict.fromkeys(TRIES, "stopped")}, ran.stderr


def test_a_file_is_read_by_a_program_that_is_shut_in() -> None:
    assert Read(b"id,name\n1,a\n").whole.shut_in is True


def test_a_large_file_stays_well_under_two_gigabytes() -> None:
    """The address space is limited to 2 GB, so the kernel itself does the checking. Also watches what is really used."""
    line = 'C-{0},Aldermere Dental {0},{1},2024-03-0{2},"Asked about the fee, twice",https://example.com/{0}\n'
    piece = "".join(line.format(i, i * 7 % 9000, i % 9 + 1) for i in range(20_000)).encode()
    size = int(os.environ.get("CHURNGRID_LARGE", 100_000_000))
    times = size // len(piece)
    head = b"id,name,fee,started,note,link\n"

    def contents():
        yield head
        for _ in range(times):
            yield piece

    import base64
    import resource
    import tempfile

    from churngrid_service.sealed import encrypt
    from files import KEY
    from files import START as BEGIN

    from churngrid_reader.reading import read

    with tempfile.TemporaryFile() as file:
        for sealed in encrypt(contents(), KEY, BEGIN):
            file.write(sealed)
        whole = len(head) + times * len(piece)
        started = time.monotonic()
        rows = sum(batch.num_rows for _, batch in read(file, base64.b64encode(KEY).decode(), whole))
        took = time.monotonic() - started
    assert rows == times * 20_000
    used = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss * 1024
    print(f"{whole / 1e9:.2f} GB in {took:.0f} s with at most {used / 1e6:.0f} MB")
    assert used < 700e6
