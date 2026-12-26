import hashlib
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from churngrid_service.files import HEADER, PIECE, DamagedFileError, decrypt, encrypt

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
