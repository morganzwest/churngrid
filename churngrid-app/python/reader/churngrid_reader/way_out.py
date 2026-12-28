"""The only way out: through the guard, to the one address a token names, then over TLS with the certificate checked.

Every failure has a name and never the words of the other side, which can hold a password (FR-33).
"""

import io
import socket
import ssl
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

from churngrid_contract.models import DatabasePass

# The guard looks a name up and may try four addresses, for ten seconds each
GUARD_WAITS = 60
SILENCE = 120
# Until everything is encrypted. A server that waits for the other side to begin is not of the kind that was chosen
GREETING = 30
# Far more than one row can be. Whatever sends more is not a database
LARGEST_MESSAGE = 64 * 1024 * 1024
# The same for the whole answer to a question about tables and columns
LARGEST_ANSWER = 64 * 1024 * 1024
REFUSED = {
    "name-not-found": "name-not-found",
    "address-refused": "address-refused",
    "port-refused": "address-refused",
    "connection-failed": "no-answer",
    "timed-out": "no-answer",
}


class NoConnectionError(Exception):
    """`problem` is one of the contract's `ConnectProblem`."""

    def __init__(self, problem: str) -> None:
        super().__init__(problem)
        self.problem = problem


def through_guard(given: DatabasePass) -> socket.socket:
    guard = given.guard
    host = given.host if ":" not in given.host else f"[{given.host}]"
    line = socket.create_connection((guard.host or "", guard.port or 8080), GUARD_WAITS)
    try:
        line.sendall(
            f"CONNECT {host}:{given.port} HTTP/1.1\r\nHost: guard\r\n"
            f"Proxy-Authorization: Bearer {given.token}\r\n\r\n".encode()
        )
        answer = b""
        # A byte at a time, because what comes after the answer is no longer the guard's
        while not answer.endswith(b"\r\n\r\n"):
            byte = line.recv(1)
            if not byte or len(answer) > 4000:
                raise OSError("The guard broke off")
            answer += byte
        first, *headers = answer.decode("latin-1").split("\r\n")
        if first.split(" ")[1] != "200":
            why = next((h.split(":", 1)[1].strip() for h in headers if h.lower().startswith("x-refused:")), "")
            if why in REFUSED:
                raise NoConnectionError(REFUSED[why])
            # Its own limits, or a token it does not know. That is ours to mend, and the work is tried again
            raise OSError("The guard refused")
        return line
    except BaseException:
        line.close()
        raise


def _trust(authority: str | None) -> ssl.SSLContext:
    trust = ssl.create_default_context()
    trust.minimum_version = ssl.TLSVersion.TLSv1_2
    if authority:
        try:
            trust.load_verify_locations(cadata=authority)
        except (ssl.SSLError, ValueError):
            raise NoConnectionError("certificate-refused") from None
        # A certificate somebody made for their own database often leaves out a field that a public one must have
        trust.verify_flags &= ~ssl.VERIFY_X509_STRICT
    return trust


@contextmanager
def handshake(line: socket.socket) -> Iterator[None]:
    """For what happens before a kind of database has its own way to say what went wrong."""
    line.settimeout(GREETING)
    try:
        yield
    except ssl.SSLError:
        raise NoConnectionError("certificate-refused") from None
    except TimeoutError:
        raise NoConnectionError("no-answer") from None
    except OSError:
        raise NoConnectionError("broken-off") from None


def _directly(trust: ssl.SSLContext, line: socket.socket, host: str) -> ssl.SSLSocket:
    return trust.wrap_socket(line, server_hostname=host)


def over_tls(
    line: socket.socket,
    given: DatabasePass,
    begin: Callable[[ssl.SSLContext, socket.socket, str], Any] = _directly,
) -> Any:
    """`begin` is for a server that has a way of its own to do it."""
    trust = _trust(given.authority and given.model_dump()["authority"])
    with handshake(line):
        return begin(trust, line, given.host)


class Incoming(io.RawIOBase):
    """What comes over the line until the time is up, however little of it comes at once."""

    def __init__(self, line: socket.socket, seconds: float) -> None:
        self._line = line
        self._until = time.monotonic() + seconds

    def readable(self) -> bool:
        return True

    def readinto(self, into: Any) -> int:
        left = self._until - time.monotonic()
        if left <= 0:
            raise NoConnectionError("broken-off")
        self._line.settimeout(min(SILENCE, left))
        try:
            return self._line.recv_into(into)
        except TimeoutError:
            raise NoConnectionError("no-answer" if left > SILENCE else "broken-off") from None


class ForHttp:
    """The connection as the standard library's HTTP sees it."""

    def __init__(self, line: socket.socket, ends: float) -> None:
        self.sendall = line.sendall
        self._line = line
        # When the answers have to be here. It may be moved between two of them
        self.ends = ends

    def makefile(self, _: str) -> io.BufferedReader:
        return io.BufferedReader(Incoming(self._line, self.ends - time.monotonic()), 64 * 1024)

    def close(self) -> None:
        """An answer is still being read when this is called. Whoever opened the line closes it."""


class Careful:
    """The connection as the driver sees it. It never takes a message that is too large, and never waits for ever."""

    def __init__(self, line: Any, seconds: float) -> None:
        self._line = line
        self._in = io.BufferedReader(Incoming(line, seconds), 64 * 1024)
        self._out = line.makefile("wb")
        # How much more may come. Set again for each question
        self.left: int = LARGEST_ANSWER
        # How much has come in all
        self.came = 0

    # ---- What a driver asks of a socket

    def makefile(self, mode: str) -> "Careful":
        return self

    def settimeout(self, _: float | None) -> None:
        """How long to wait is not for a driver to say."""

    def sendall(self, data: bytes) -> None:
        self.write(data)
        self.flush()

    def read(self, size: int) -> bytes:
        self.left -= size
        self.came += size
        if not 0 <= size <= LARGEST_MESSAGE or self.left < 0:
            raise NoConnectionError("broken-off")
        return self._in.read(size)

    def recv_into(self, into: memoryview, size: int) -> int:
        into[:size] = self.read(size)
        return size

    def write(self, data: bytes) -> None:
        self._out.write(data)

    def flush(self) -> None:
        self._out.flush()

    def close(self) -> None:
        for part in (self._out, self._line):
            try:
                part.close()
            except OSError:
                pass
