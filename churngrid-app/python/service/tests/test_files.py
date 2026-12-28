import base64
import hashlib
import io
import json
import socketserver
import threading
from collections.abc import Callable
from pathlib import Path

import pytest
from churngrid_contract.models import FilePass
from hypothesis import given, settings
from hypothesis import strategies as st

from churngrid_service.files import fetch, fetch_sealed
from churngrid_service.sealed import HEADER, PIECE, DamagedFileError, Sealed, decrypt, encrypt

KEY = hashlib.sha256(b"shared example").digest()
START = b"CGF1" + (7).to_bytes(4, "big") + hashlib.sha256(b"salt").digest()
PLAIN = bytes(i % 251 for i in range(PIECE + 1000))
EXAMPLE = (Path(__file__).parent / "example.cgf").read_bytes()


def test_reads_what_typescript_wrote_and_writes_the_same() -> None:
    assert b"".join(decrypt([EXAMPLE], KEY)) == PLAIN
    assert b"".join(encrypt([PLAIN], KEY, START)) == EXAMPLE


@settings(max_examples=60, deadline=None)
@given(st.integers(0, PIECE * 2 + 50), st.integers(1, PIECE * 2))
def test_any_size_in_any_chunks(size: int, step: int) -> None:
    plain = (PLAIN * 3)[:size]
    locked = b"".join(encrypt((plain[i : i + step] for i in range(0, size, step)), KEY, START))
    assert b"".join(decrypt((locked[i : i + step] for i in range(0, len(locked), step)), KEY)) == plain


def test_notices_every_way_a_file_can_be_altered() -> None:
    first = EXAMPLE[HEADER : HEADER + PIECE + 16]
    flipped = bytearray(EXAMPLE)
    flipped[HEADER + 3] ^= 1
    for bad in (
        b"",
        EXAMPLE[:10],
        EXAMPLE[:HEADER],
        EXAMPLE[: HEADER + PIECE + 16],
        EXAMPLE[:-1],
        EXAMPLE + b"x",
        EXAMPLE[:HEADER] + first + first + EXAMPLE[HEADER + PIECE + 16 :],
        b"XXXX" + EXAMPLE[4:],
        bytes(flipped),
    ):
        with pytest.raises(DamagedFileError):
            b"".join(decrypt([bad], KEY))
    with pytest.raises(DamagedFileError):
        b"".join(decrypt([EXAMPLE], bytes(32)))


@settings(max_examples=60, deadline=None)
@given(st.integers(0, PIECE * 2 + 50), st.data())
def test_any_part_can_be_read_by_itself(size: int, data: st.DataObject) -> None:
    plain = (PLAIN * 3)[:size]
    file = Sealed(io.BytesIO(b"".join(encrypt([plain], KEY, START))), KEY, size)
    beside = io.BytesIO(plain)
    for _ in range(8):
        at, length = data.draw(st.integers(0, size + 9)), data.draw(st.integers(0, PIECE + 9))
        assert (file.seek(at), beside.seek(at)) == (at, at)
        assert file.read(length) == beside.read(length)
        assert file.tell() == beside.tell()
    assert file.seek(0, io.SEEK_END) == size


def test_a_part_that_was_altered_is_noticed_when_it_is_read() -> None:
    size = len(PLAIN)
    for at in (HEADER + 5, HEADER + PIECE + 30, len(EXAMPLE) - 1):
        altered = bytearray(EXAMPLE)
        altered[at] ^= 1
        with pytest.raises(DamagedFileError):
            Sealed(io.BytesIO(altered), KEY, size).readall()
    # Cut to a length that would fit fewer pieces, and said to be that long
    with pytest.raises(DamagedFileError):
        Sealed(io.BytesIO(EXAMPLE[: HEADER + PIECE + 16]), KEY, PIECE).readall()
    with pytest.raises(DamagedFileError):
        Sealed(io.BytesIO(EXAMPLE), KEY, size - 1)


@pytest.mark.parametrize("get", [fetch, fetch_sealed])
@pytest.mark.parametrize("whole", [True, False])
@pytest.mark.parametrize("came", [0, 100, PIECE])
def test_a_broken_connection_is_not_an_altered_file(get: Callable, whole: bool, came: int) -> None:
    """Part of a file, from a storage that says how long all of it is, or that this is all of it."""
    told, error = (len(EXAMPLE), ConnectionError) if whole else (came, DamagedFileError)

    class Half(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            while self.rfile.readline().strip():
                pass
            self.wfile.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % told)
            self.wfile.write(EXAMPLE[:came])

    with socketserver.TCPServer(("127.0.0.1", 0), Half) as server:
        threading.Thread(target=server.handle_request).start()
        given = {
            "url": f"http://127.0.0.1:{server.server_address[1]}/",
            "key": base64.b64encode(KEY).decode(),
            "size": len(PLAIN),
            "headers": {},
        }
        with pytest.raises(error):
            get(FilePass.model_validate_json(json.dumps(given)), len(PLAIN))
