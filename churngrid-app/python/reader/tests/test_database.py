"""Databases that are not what they say they are. Real ones are in `packages/sources/test`."""

import datetime as dt
import json
import socket
import ssl
import struct
import threading
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from churngrid_contract.models import DatabasePass
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from churngrid_reader import postgres, way_out
from churngrid_reader.database import connect
from churngrid_reader.postgres import Column, Postgres, _OursError, _Rows, quoted
from churngrid_reader.refusal import RefusedError
from churngrid_reader.table import Notes
from churngrid_reader.way_out import NoConnectionError

HOST = "db.fernhill.example"
PASSWORD = "otter-candle-42"  # noqa: S105
type Script = Callable[[ssl.SSLSocket], None]


def message(code: bytes, body: bytes = b"") -> bytes:
    return code + struct.pack("!I", len(body) + 4) + body


SIGNED_IN = message(b"R", struct.pack("!I", 0))
READY = message(b"Z", b"T")
DONE = message(b"C", b"BEGIN\0") + READY


@pytest.fixture(scope="module")
def certificate(tmp_path_factory) -> tuple[str, Path]:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, HOST)])
    now = dt.datetime.now(dt.UTC)
    made = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(1)
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(HOST)]), False)
        .sign(key, hashes.SHA256())
    )
    text = made.public_bytes(serialization.Encoding.PEM)
    plain = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    file = tmp_path_factory.mktemp("tls") / "both.pem"
    file.write_bytes(plain + text)
    return text.decode(), file


@pytest.fixture
def meet(certificate):
    """Stands in for the guard and for the server behind it. `script` is what the server does once TLS is there."""
    authority, file = certificate
    listening: list[socket.socket] = []

    def start(script: Script, first: bytes = b"S", head: bytes = b"HTTP/1.1 200 Connected\r\n\r\n") -> DatabasePass:
        server = socket.create_server(("127.0.0.1", 0))
        listening.append(server)

        def run() -> None:
            line, _ = server.accept()
            try:
                asked = b""
                while not asked.endswith(b"\r\n\r\n"):
                    asked += line.recv(1)
                assert asked.startswith(f"CONNECT {HOST}:5432 HTTP/1.1\r\n".encode())
                line.sendall(head)
                if not (question := line.recv(8, socket.MSG_WAITALL)):
                    return
                assert question == way_out.ASK_FOR_TLS
                line.sendall(first)
                if first != b"S":
                    return
                trust = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                trust.load_cert_chain(file)
                with trust.wrap_socket(line, server_side=True) as tls:
                    tls.recv(1000)
                    script(tls)
            except OSError:
                # The reader hung up, as it should
                pass
            finally:
                line.close()

        threading.Thread(target=run, daemon=True).start()
        return DatabasePass(
            kind="postgres",
            host=HOST,
            port=5432,
            database="fernhill",
            user="reader",
            password=PASSWORD,
            authority=authority,
            guard=f"http://127.0.0.1:{server.getsockname()[1]}",
            token="made-up",  # noqa: S106
        )

    yield start
    for server in listening:
        server.close()


def problem(given: DatabasePass) -> str:
    result = connect({"do": "connect", "database": given.model_dump(mode="json")}, lambda _: None)
    assert PASSWORD not in json.dumps(result)
    assert set(result) == {"failed"}
    return result["failed"]


def forever(piece: bytes) -> Script:
    def script(tls: ssl.SSLSocket) -> None:
        while True:
            tls.sendall(piece)

    return script


def once(*pieces: bytes) -> Script:
    def script(tls: ssl.SSLSocket) -> None:
        for piece in pieces:
            tls.sendall(piece)
        # Leaves the line open, so that hanging up is never the answer
        tls.recv(1000)
        time.sleep(3)

    return script


@pytest.mark.parametrize(
    "script",
    [
        once(b"R" + struct.pack("!I", 0x7FFFFFFF)),
        once(b"R" + struct.pack("!I", 0xFFFFFFFF)),
        once(b"R" + struct.pack("!I", 0)),
        once(bytes(range(256)) * 40),
        once(message(b"?", b"what")),
        once(message(b"R", struct.pack("!I", 99))),
        once(message(b"S", b"client_encoding\0no-such-thing\0"), SIGNED_IN, READY, message(b"E", b"S\xff\0\0")),
        # Rows nobody asked for
        once(SIGNED_IN, READY, message(b"D", b"\x00\x05"), DONE),
        lambda _: None,
    ],
)
def test_nonsense_is_a_broken_connection(meet, script) -> None:
    started = time.monotonic()
    assert problem(meet(script)) == "broken-off"
    assert time.monotonic() - started < 3


def test_an_answer_without_an_end_is_cut_short(meet, monkeypatch) -> None:
    monkeypatch.setattr(way_out, "LARGEST_ANSWER", 1_000_000)
    monkeypatch.setattr(postgres, "LARGEST_ANSWER", 1_000_000)
    notice = message(b"N", b"Mhello\0\0" * 200)
    started = time.monotonic()
    assert problem(meet(forever(notice))) == "broken-off"
    assert time.monotonic() - started < 3


def test_a_server_that_drips_is_left_after_a_while(meet) -> None:
    def drip(tls: ssl.SSLSocket) -> None:
        while True:
            tls.sendall(message(b"N", b"Mwait\0\0"))
            time.sleep(0.01)

    given = meet(drip)
    started = time.monotonic()
    with pytest.raises(NoConnectionError, match="broken-off"):
        Postgres(given, 0.5)
    assert time.monotonic() - started < 3


def test_a_server_that_says_nothing_is_left_after_a_while(meet, monkeypatch) -> None:
    monkeypatch.setattr(way_out, "SILENCE", 0.3)
    assert problem(meet(once())) == "no-answer"


@pytest.mark.parametrize(
    ("code", "failed"),
    [
        ("28P01", "sign-in-refused"),
        ("28000", "sign-in-refused"),
        ("3D000", "no-such-database"),
        ("53300", "too-many-connections"),
        ("57P03", "no-answer"),
        ("XX000", "broken-off"),
    ],
)
def test_what_the_server_says_goes_no_further(meet, code, failed) -> None:
    said = f"SFATAL\0C{code}\0Mpassword {PASSWORD} for <script>alert(1)</script>\0\0".encode()
    assert problem(meet(once(message(b"E", said)))) == failed


@pytest.mark.parametrize(("first", "failed"), [(b"N", "not-encrypted"), (b"E", "broken-off"), (b"H", "broken-off")])
def test_nothing_is_said_without_tls(meet, first, failed) -> None:
    def script(_: ssl.SSLSocket) -> None:
        raise AssertionError("It went on")

    assert problem(meet(script, first)) == failed


@pytest.mark.parametrize(
    ("why", "failed"),
    [
        ("name-not-found", "name-not-found"),
        ("address-refused", "address-refused"),
        ("port-refused", "address-refused"),
        ("connection-failed", "no-answer"),
        ("timed-out", "no-answer"),
    ],
)
def test_the_guard_says_why(meet, why, failed) -> None:
    head = f"HTTP/1.1 403 Refused\r\nx-refused: {why}\r\n\r\n".encode()
    assert problem(meet(once(), head=head)) == failed


@pytest.mark.parametrize("head", [b"HTTP/1.1 407 Refused\r\nx-refused: token-refused\r\n\r\n", b"x" * 5000])
def test_a_guard_that_is_wrong_is_not_the_customers_doing(meet, head) -> None:
    # The work is tried again, and nobody is told that their database is at fault
    with pytest.raises(OSError, match="guard"):
        problem(meet(once(), head=head))


def rows(*pieces: bytes, columns: int = 2) -> list[dict[str, object]]:
    out: list[dict[str, object]] = []
    into = _Rows([f"c{i}" for i in range(columns)], lambda batch: out.extend(batch.to_pylist()), Notes())
    for piece in pieces:
        into.write(piece)
    into.flush()
    return out


def test_rows_must_fit() -> None:
    assert rows(b"1,a\n", b'2,"x\ny"\n') == [{"c0": "1", "c1": "a"}, {"c0": "2", "c1": "x\ny"}]
    assert rows(b"1\n", b"\n", b"3\n", columns=1) == [{"c0": "1"}, {"c0": None}, {"c0": "3"}]
    for bad in (b"1\n", b"1,2,3\n", b'1,"open\n'):
        with pytest.raises(NoConnectionError):
            rows(b"1,a\n", bad)


def test_a_table_has_an_end(monkeypatch) -> None:
    monkeypatch.setattr(postgres, "LARGEST_TABLE", 100)
    with pytest.raises(_OursError) as caught:
        rows(*[b"1,a\n"] * 30)
    assert isinstance(caught.value.__cause__, RefusedError)


def test_a_name_never_ends_its_own_quotation() -> None:
    assert quoted('a" ; drop table x; --') == '"a"" ; drop table x; --"'
    column = Column('b" from pg_authid --', "text", "S", False, 0, False)
    assert column.text == 'left("b"" from pg_authid --"::text, 4001)'
    with pytest.raises(NoConnectionError):
        quoted("a\0b")


@pytest.mark.parametrize("until", ["", "now()", "2026-01-01 00:00:00'; select 1; --", "2026-01-01 00:00:00\n"])
def test_a_moment_is_only_ever_a_moment(until) -> None:
    with pytest.raises(NoConnectionError):
        postgres._moment(until)


@pytest.mark.parametrize(
    ("name", "says"),
    [
        *[(n, True) for n in ("updated_at", "UpdatedAt", "last_modified", "modified_date", "date_modified")],
        *[
            (n, True)
            for n in ("LastModifiedDate", "changed_on", "SystemModstamp", "last_update_time", "row_updated_at")
        ],
        *[(n, False) for n in ("created_at", "signed_on", "update_count", "plan_changed_reason", "exchanged_at")],
    ],
)
def test_which_columns_say_when_a_row_was_changed(name, says) -> None:
    table = postgres.Table(1, "public", "t", "r", 1, False, "t", [Column(name, "timestamptz", "D", False, 0, False)])
    assert (table.changed is not None) is says
