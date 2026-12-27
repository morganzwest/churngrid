"""The only way out: through the guard, to the one address a token names, then over TLS with the certificate checked.

Every failure has a name and never the words of the other side, which can hold a password (FR-33).
"""

import socket
import ssl
import time

from churngrid_contract.models import DatabasePass

# The guard looks a name up and may try four addresses, for ten seconds each
GUARD_WAITS = 60
SILENCE = 120
# Far more than one row can be. Whatever sends more is not a database
LARGEST_MESSAGE = 64 * 1024 * 1024
# The same for the whole answer to a question about tables and columns
LARGEST_ANSWER = 64 * 1024 * 1024
ASK_FOR_TLS = b"\x00\x00\x00\x08\x04\xd2\x16\x2f"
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


def over_tls(line: socket.socket, given: DatabasePass) -> ssl.SSLSocket:
    """PostgreSQL first asks in the clear whether there is TLS. Nothing else is ever sent without it."""
    trust = _trust(given.authority and given.model_dump()["authority"])
    try:
        line.settimeout(30)
        line.sendall(ASK_FOR_TLS)
        answer = line.recv(1)
        if answer != b"S":
            # Anything but S and N is no PostgreSQL
            raise NoConnectionError("not-encrypted" if answer == b"N" else "broken-off")
        return trust.wrap_socket(line, server_hostname=given.host)
    except ssl.SSLError:
        raise NoConnectionError("certificate-refused") from None
    except TimeoutError:
        raise NoConnectionError("no-answer") from None
    except OSError:
        raise NoConnectionError("broken-off") from None


class Careful:
    """The connection as the driver sees it. It never takes a message that is too large, and never waits for ever."""

    def __init__(self, line: ssl.SSLSocket, seconds: float) -> None:
        self._line = line
        self._stream = line.makefile("rwb")
        self._until = time.monotonic() + seconds
        # How much more may come. Set again for each question
        self.left: int = LARGEST_ANSWER
        line.settimeout(SILENCE)

    def makefile(self, mode: str) -> "Careful":
        assert mode == "rwb"  # noqa: S101
        return self

    def read(self, size: int) -> bytes:
        self.left -= size
        if not 0 <= size <= LARGEST_MESSAGE or self.left < 0 or time.monotonic() > self._until:
            raise NoConnectionError("broken-off")
        try:
            return self._stream.read(size) if size else b""
        except TimeoutError:
            raise NoConnectionError("no-answer") from None

    def write(self, data: bytes) -> None:
        self._stream.write(data)

    def flush(self) -> None:
        self._stream.flush()

    def close(self) -> None:
        for part in (self._stream, self._line):
            try:
                part.close()
            except OSError:
                pass
