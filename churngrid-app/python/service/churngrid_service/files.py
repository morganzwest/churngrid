"""Files the app lets one job read or write, for a few minutes each (`FilePass`)."""

import base64
import hashlib
import tempfile
import urllib.request
from collections.abc import Iterable, Iterator
from http.client import HTTPResponse
from typing import IO

from churngrid_contract.models import FilePass

from .sealed import PIECE, DamagedFileError, decrypt, encrypt, sealed_size


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_: object, **__: object) -> None:
        return None


# Object storage on the private network only. No proxy from the environment, and nowhere it might send us on to
_storage = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirects())


def _checked(url: str) -> str:
    if not url.startswith(("http://", "https://")):
        raise ValueError("Not a storage address")
    return url


def _arriving(answer: HTTPResponse, most: int) -> Iterator[bytes]:
    """A connection that breaks off is not an altered file, and the same work can be tried again."""
    while chunk := answer.read(most):
        # Before a short piece is handed on, because whoever gets it would call the file damaged
        if len(chunk) == most:
            yield chunk
        else:
            break
    if answer.length:
        raise ConnectionError("The file did not arrive whole")
    if chunk:
        yield chunk


def fetch(given: FilePass, most: int, wait: float = 60) -> IO[bytes]:
    """A whole file on this machine's scratch disk, gone once closed. Refuses one that is larger than expected."""
    if given.size is None or given.size > most:
        raise DamagedFileError
    with _storage.open(_checked(str(given.url)), timeout=wait) as answer:
        out = tempfile.TemporaryFile()
        size = 0
        try:
            for piece in decrypt(_arriving(answer, PIECE), base64.b64decode(given.key)):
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
            for chunk in _arriving(answer, PIECE * 4):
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
