"""Encrypted files, in the format of `packages/storage/src/format.ts`. One shared example proves they are the same."""

import base64
import hashlib
import io
import struct
import tempfile
import urllib.request
from collections.abc import Iterable, Iterator
from typing import IO

from churngrid_contract.models import FilePass
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

PIECE = 65_536
TAG = 16
HEADER = 40
MAGIC = b"CGF1"


class DamagedFileError(Exception):
    """This file is damaged or does not belong here."""


def _nonce(number: int, last: bool) -> bytes:
    return bytes(7) + struct.pack(">IB", number, last)


def _pieces(source: Iterable[bytes], size: int) -> Iterator[tuple[bytes, bool]]:
    """Cuts a stream into pieces of one size and says which is the last. An empty stream has one empty piece."""
    waiting = bytearray()
    for chunk in source:
        waiting += chunk
        # A full piece is only sent on once more has arrived, because until then it may be the last
        while len(waiting) > size:
            yield bytes(waiting[:size]), False
            del waiting[:size]
    yield bytes(waiting), True


def sealed_size(size: int) -> int:
    """How long the encrypted file is, for contents of this size."""
    return HEADER + size + TAG * max(1, -(-size // PIECE))


class Sealed(io.RawIOBase):
    """An encrypted file read from any place in it. Nothing readable is ever written to a disk."""

    def __init__(self, file: IO[bytes], key: bytes, size: int) -> None:
        self._file = file
        self._lock = AESGCM(key)
        self._size = size
        self._last = max(1, -(-size // PIECE)) - 1
        self._at = 0
        self._held = -1
        self._piece = b""
        if file.seek(0, io.SEEK_END) != sealed_size(size):
            raise DamagedFileError

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._at

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        start = {io.SEEK_SET: 0, io.SEEK_CUR: self._at, io.SEEK_END: self._size}[whence]
        if start + offset < 0:
            raise ValueError("Before the start of the file")
        self._at = start + offset
        return self._at

    def readinto(self, into: bytearray | memoryview) -> int:  # type: ignore[override]
        view = memoryview(into).cast("B")
        done = 0
        while done < len(view) and self._at < self._size:
            number, inside = divmod(self._at, PIECE)
            if number != self._held:
                self._piece, self._held = self._open(number), number
            part = self._piece[inside : inside + len(view) - done]
            view[done : done + len(part)] = part
            done += len(part)
            self._at += len(part)
        return done

    def _open(self, number: int) -> bytes:
        self._file.seek(HEADER + number * (PIECE + TAG))
        wanted = (PIECE if number < self._last else self._size - number * PIECE) + TAG
        locked = b""
        while len(locked) < wanted and (more := self._file.read(wanted - len(locked))):
            locked += more
        try:
            return self._lock.decrypt(_nonce(number, number == self._last), locked, None)
        except (InvalidTag, ValueError):
            raise DamagedFileError from None


def encrypt(source: Iterable[bytes], key: bytes, start: bytes) -> Iterator[bytes]:
    """`start` is the header, which the app makes together with the key."""
    if len(start) != HEADER or not start.startswith(MAGIC):
        raise ValueError("The start of the file is not valid")
    lock = AESGCM(key)
    yield start
    for number, (piece, last) in enumerate(_pieces(source, PIECE)):
        yield lock.encrypt(_nonce(number, last), piece, None)


def decrypt(source: Iterable[bytes], key: bytes) -> Iterator[bytes]:
    """Gives out only what has been checked. Read to the end before trusting that it is whole."""
    chunks = iter(source)
    start = bytearray()
    while len(start) < HEADER:
        try:
            start += next(chunks)
        except StopIteration:
            raise DamagedFileError from None
    if not start.startswith(MAGIC):
        raise DamagedFileError

    def rest() -> Iterator[bytes]:
        yield bytes(start[HEADER:])
        yield from chunks

    lock = AESGCM(key)
    for number, (piece, last) in enumerate(_pieces(rest(), PIECE + TAG)):
        try:
            yield lock.decrypt(_nonce(number, last), piece, None)
        except InvalidTag:
            raise DamagedFileError from None


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_: object, **__: object) -> None:
        return None


# Object storage on the private network only. No proxy from the environment, and nowhere it might send us on to
_storage = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirects())


def _checked(url: str) -> str:
    if not url.startswith(("http://", "https://")):
        raise ValueError("Not a storage address")
    return url


def fetch(given: FilePass, most: int, wait: float = 60) -> IO[bytes]:
    """A whole file on this machine's scratch disk, gone once closed. Refuses one that is larger than expected."""
    if given.size is None or given.size > most:
        raise DamagedFileError
    with _storage.open(_checked(str(given.url)), timeout=wait) as answer:
        out = tempfile.TemporaryFile()
        size = 0
        try:
            for piece in decrypt(iter(lambda: answer.read(PIECE), b""), base64.b64decode(given.key)):
                size += len(piece)
                out.write(piece)
            if size != given.size:
                raise DamagedFileError
        except BaseException:
            out.close()
            raise
    out.seek(0)
    return out


def fetch_sealed(given: FilePass, most: int, wait: float = 60) -> IO[bytes]:
    """The file as it is kept, still encrypted, for `Sealed` to read."""
    if given.size is None or given.size > most:
        raise DamagedFileError
    out = tempfile.TemporaryFile()
    try:
        with _storage.open(_checked(str(given.url)), timeout=wait) as answer:
            left = sealed_size(given.size)
            while chunk := answer.read(min(PIECE * 4, left + 1)):
                left -= len(chunk)
                if left < 0:
                    break
                out.write(chunk)
        if left != 0:
            raise DamagedFileError
        out.flush()
    except BaseException:
        out.close()
        raise
    return out


def send(given: FilePass, source: Iterable[bytes], wait: float = 600) -> dict[str, str | int]:
    """Writes a file once. Gives back the fingerprint and size of the contents."""
    if given.start is None:
        raise ValueError("This pass is for reading")
    seen, size = hashlib.sha256(), 0

    def counted() -> Iterator[bytes]:
        nonlocal size
        for chunk in source:
            seen.update(chunk)
            size += len(chunk)
            yield chunk

    # Storage wants to know the length first, so the encrypted file is finished before it is sent
    with tempfile.TemporaryFile() as out:
        for piece in encrypt(counted(), base64.b64decode(given.key), base64.b64decode(given.start)):
            out.write(piece)
        length = out.tell()
        out.seek(0)
        asked = urllib.request.Request(  # noqa: S310
            _checked(str(given.url)),
            data=out,
            method="PUT",
            headers={
                **given.headers,
                "content-length": str(length),
                "content-type": "application/octet-stream",
            },
        )
        with _storage.open(asked, timeout=wait):
            pass
    return {"fingerprint": seen.hexdigest(), "size": size}
