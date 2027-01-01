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

import pyarrow as pa
import pytest
from churngrid_contract.models import DatabasePass, Refusal, TableCompareRequest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from churngrid_reader import connector, mysql, postgres, way_out
from churngrid_reader.connector import Column, OursError, Rows, Table, _moment
from churngrid_reader.database import _all_differ, _all_or_nothing, _table, connect
from churngrid_reader.postgres import Postgres, _Csv, column, quoted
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
    wrong: list[AssertionError] = []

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
                assert question == postgres.ASK_FOR_TLS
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
            except AssertionError as error:
                wrong.append(error)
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
    assert not wrong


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


def test_a_message_that_drips_is_left_too(meet) -> None:
    def drip(tls: ssl.SSLSocket) -> None:
        tls.sendall(b"N" + struct.pack("!I", 100_000))
        while True:
            tls.sendall(b"x")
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
        ("42501", "sign-in-refused"),
        ("42501\0Rcheck_enable_rls", "hidden-rows"),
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


class Shelf(connector.Connector):
    """One table, `clients`, in which rows may be hidden."""

    def __init__(self, sight) -> None:
        self.sight = sight
        self.readied: list[str] = []

    def _close(self) -> None: ...
    def _problem(self, error: Exception) -> None: ...
    def is_master(self) -> bool:
        return False

    def _found(self) -> list[Table]:
        return [Table("clients", "clients", 1, False, columns=[Column("id", "id")], sight=self.sight)]

    def ready(self, table: Table) -> None:
        self.readied.append(table.name)

    def sample(self, table, columns=None, seconds=10):
        raise NoConnectionError("hidden-rows")

    def count(self, table, seconds=10) -> None: ...
    def whole(self, table, columns, give, notes) -> None: ...
    def since(self, table, columns, changed, until, give, notes) -> None: ...
    def state(self, table, changed, until):
        return 1, 0, 0, None


@pytest.mark.parametrize(
    ("sight", "partly", "may"),
    [
        (None, None, True),
        ("part", None, False),
        ("part", False, False),
        ("part", True, True),
        ("filtered", None, True),
        ("unknown", None, True),
    ],
)
def test_a_part_is_only_read_when_somebody_wants_it(sight, partly, may) -> None:
    db = Shelf(sight)
    asked = TableCompareRequest.model_construct(table="clients", partly=partly)
    if may:
        assert _table(db, asked).sight == sight
    else:
        with pytest.raises(NoConnectionError, match="hidden-rows"):
            _table(db, asked)
    assert db.readied == (["clients"] if may else [])


def test_a_view_that_runs_into_a_policy_is_left_out_and_says_why() -> None:
    with pytest.raises(NoConnectionError, match="nothing-readable"):
        connector.look(Shelf(None), "postgres", lambda _: None)
    why = connector._sample(Shelf(None), Shelf(None)._found()[0])
    assert isinstance(why, str)
    assert "row-level security" in why
    # As long as the contract lets it be
    assert len(why) <= 200


def test_a_view_that_was_copied_before_is_refused_when_it_runs_into_a_policy() -> None:
    # Nobody could agree to a part of it, so this must not pass for a table with hidden rows
    view = Table("v", "v", 1, False, solid=False, shown="v" * 200)
    with pytest.raises(RefusedError) as refused, _all_or_nothing(view):
        raise NoConnectionError("hidden-rows")
    said = Refusal(title=refused.value.title, text=refused.value.text)
    assert "cannot be copied in part" in said.text
    # Any other failure stays what it is, and so does a table whose policies changed a moment ago
    with pytest.raises(NoConnectionError, match="no-answer"), _all_or_nothing(view):
        raise NoConnectionError("no-answer")
    with pytest.raises(NoConnectionError, match="hidden-rows"), _all_or_nothing(Table("t", "t", 1, False)):
        raise NoConnectionError("hidden-rows")


def rows(*pieces: bytes, columns: int = 2) -> list[dict[str, object]]:
    out: list[dict[str, object]] = []
    into = _Csv(Rows([f"c{i}" for i in range(columns)], lambda batch: out.extend(batch.to_pylist()), Notes()))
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
    monkeypatch.setattr(connector, "LARGEST_TABLE", 100)
    with pytest.raises(OursError) as caught:
        rows(*[b"1,a\n"] * 30)
    assert isinstance(caught.value.__cause__, RefusedError)


def test_a_name_never_ends_its_own_quotation() -> None:
    assert quoted('a" ; drop table x; --') == '"a"" ; drop table x; --"'
    made = column('b" from pg_authid --', "text", "S", 0, False)
    assert made.text == 'left("b"" from pg_authid --"::text, 4001)'
    with pytest.raises(NoConnectionError):
        quoted("a\0b")


@pytest.mark.parametrize("until", ["", "now()", "2026-01-01 00:00:00'; select 1; --", "2026-01-01 00:00:00\n"])
def test_a_moment_is_only_ever_a_moment(until) -> None:
    with pytest.raises(NoConnectionError):
        _moment(until)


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
    table = Table("t", "t", 1, False, columns=[Column(name, name, "date", True)])
    assert (table.changed is not None) is says


# ---- MySQL

GREETING = (
    b"\x0a8.4.0\0"
    + struct.pack("<I", 1)
    + b"abcdefgh\0"
    + b"\xff\xff\x21\x02\x00\xff\xdf\x15"
    + bytes(10)
    + b"ijklmnopqrst\0caching_sha2_password\0"
)


def packet(number: int, body: bytes) -> bytes:
    return struct.pack("<I", len(body))[:3] + bytes([number]) + body


OK = b"\x00\x00\x00\x02\x00\x00\x00"


@pytest.fixture
def meet_mysql(certificate):
    """The same for MySQL, where the server speaks first. `script` begins once it was told who asks."""
    authority, file = certificate
    listening: list[socket.socket] = []
    wrong: list[AssertionError] = []

    def start(script: Script, first: bytes = packet(0, GREETING)) -> DatabasePass:
        server = socket.create_server(("127.0.0.1", 0))
        listening.append(server)

        def run() -> None:
            line, _ = server.accept()
            try:
                asked = b""
                while not asked.endswith(b"\r\n\r\n"):
                    asked += line.recv(1)
                line.sendall(b"HTTP/1.1 200 Connected\r\n\r\n" + first)
                # Who signs in is not said before TLS
                assert b"reader" not in line.recv(36, socket.MSG_WAITALL)
                trust = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                trust.load_cert_chain(file)
                with trust.wrap_socket(line, server_side=True) as tls:
                    tls.recv(1000)
                    script(tls)
            except OSError:
                pass
            except AssertionError as error:
                wrong.append(error)
            finally:
                line.close()

        threading.Thread(target=run, daemon=True).start()
        return DatabasePass(
            kind="mysql",
            host=HOST,
            port=3306,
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
    assert not wrong


@pytest.mark.parametrize(
    ("script", "failed"),
    [
        (lambda _: None, "broken-off"),
        (once(packet(9, OK)), "broken-off"),
        (once(packet(3, b"")), "broken-off"),
        (once(packet(3, b"\xfe" + b"no_such_way\0" + b"x" * 20)), "sign-in-refused"),
        # A way that the driver knows, but has no part for
        (once(packet(3, b"\xfe" + b"client_ed25519\0" + b"x" * 32)), "sign-in-refused"),
        (once(bytes(range(255, -1, -1)) * 40), "broken-off"),
        # A row nobody asked for, and a table with more columns than were promised
        (once(packet(3, OK), *[packet(1, OK)] * 3, packet(1, b"\x01"), packet(2, b"\x03def")), "broken-off"),
    ],
)
def test_nonsense_from_mysql_has_a_name(meet_mysql, script, failed) -> None:
    started = time.monotonic()
    assert problem(meet_mysql(script)) == failed
    assert time.monotonic() - started < 3


def test_mysql_gets_none_of_our_files(meet_mysql, tmp_path) -> None:
    file, heard, ended = tmp_path / "ours.txt", [], threading.Event()
    file.write_text("harbour lights")

    def script(tls: ssl.SSLSocket) -> None:
        try:
            tls.sendall(packet(3, OK))
            # It answers the fourth question by asking for a file
            for answer in (OK, OK, OK, b"\xfb" + str(file).encode()):
                heard.append(tls.recv(1000))
                tls.sendall(packet(1, answer))
            # A file would come at once
            tls.settimeout(0.5)
            while said := tls.recv(1000):
                heard.append(said)
        finally:
            ended.set()

    assert problem(meet_mysql(script)) == "broken-off"
    # Only then has it heard everything that was said
    assert ended.wait(10)
    assert len(heard) >= 4
    assert b"harbour" not in b"".join(heard)


# ---- A MySQL that signs people in and answers

ENDS, MORE = b"\xfe\0\0\x02\0", b"\xfe\0\0\x0a\0"


def said(value: str | None) -> bytes:
    return b"\xfb" if value is None else bytes([len(value.encode())]) + value.encode()


def result(width: int, *rows: tuple[str | None, ...], ends: bytes = ENDS) -> list[bytes]:
    field = said("def") + b"\0" * 5 + b"\x0c" + struct.pack("<HIBHB", 45, 100, 253, 0, 0) + b"\0\0"
    return [bytes([width]), *[field] * width, ENDS, *(b"".join(map(said, row)) for row in rows), ends]


def answers(own: dict[str, list[bytes]], on: bytes = b"") -> Script:
    """`own` is what it says to a question with these words in it, and `on` what it then goes on to say for ever."""
    usual = {
        "information_schema.tables": result(3, ("clients", "BASE TABLE", "10")),
        "information_schema.statistics": result(3),
        "key_column_usage": result(2),
        "information_schema.columns": result(5, ("clients", "id", "int", "int", "select")),
        "show grants": result(1, ("GRANT USAGE ON *.* TO `reader`@`%`",)),
        "select ": result(1, ("1",), ("2",)),
    }

    def script(tls: ssl.SSLSocket) -> None:
        tls.sendall(packet(3, OK))
        while head := tls.recv(4):
            asked = tls.recv(int.from_bytes(head[:3], "little"))[1:].decode()
            words = next((words for words in [*own, *usual] if words in asked), None)
            pieces = {**usual, **own}[words] if words else [OK]
            tls.sendall(b"".join(packet(i % 256, piece) for i, piece in enumerate(pieces, 1)))
            while on and words in own:
                pieces.append(on)
                tls.sendall(packet(len(pieces) % 256, on))

    return script


@pytest.mark.parametrize(
    ("words", "answer"),
    [
        ("information_schema.tables", result(3, ("clients", "BASE TABLE", "harbour"))),
        ("information_schema.tables", result(2, ("clients", "BASE TABLE"))),
        ("information_schema.columns", result(5, ("clients", "id", "int", "int", None))),
        ("show grants", result(2, ("GRANT", "ALL"))),
        # More than was asked for
        ("from `clients`", result(2, ("1", "2"))),
        ("from `clients`", result(0)),
    ],
)
def test_a_catalogue_that_makes_no_sense_has_a_name(meet_mysql, words, answer) -> None:
    assert problem(meet_mysql(answers({words: answer}))) in ("broken-off", "nothing-readable")


def test_a_part_of_a_key_that_is_hidden_still_counts(meet_mysql) -> None:
    keys = result(3, ("clients", "id", "1"), ("clients", "secret", "2"))
    with mysql.MySql(meet_mysql(answers({"information_schema.statistics": keys})), 20) as db:
        assert db.tables()[0].key == []


def test_a_server_from_before_there_were_roles(meet_mysql) -> None:
    refusal = b"\xff" + struct.pack("<H", 1064) + b"#42000syntax"
    given = meet_mysql(answers({"set role all": [refusal]}))
    found = connect({"do": "connect", "database": given.model_dump(mode="json")}, lambda _: None)["found"]
    assert found["can_write"] is False


@pytest.mark.filterwarnings("error::pytest.PytestUnraisableExceptionWarning")
def test_what_comes_after_the_rows_reaches_nobody(meet_mysql, capfd) -> None:
    refusal = b"\xff" + struct.pack("<H", 1234) + f"#28000password {PASSWORD}".encode()
    script = answers({"from `clients`": [*result(1, ("1",), ends=MORE), refusal]})
    assert problem(meet_mysql(script)) == "broken-off"
    assert PASSWORD not in "".join(capfd.readouterr())


@pytest.mark.parametrize(
    ("width", "on", "wrong"),
    [
        # Bytes that belong to no value, and rows of nothing
        (1, b"\x01x" + bytes(100_000), RefusedError),
        (0, b"\x01", NoConnectionError),
        # One row that never ends
        (1, bytes(0xFFFFFF), NoConnectionError),
    ],
)
def test_a_table_of_mysql_has_an_end(meet_mysql, monkeypatch, width, on, wrong) -> None:
    monkeypatch.setattr(connector, "LARGEST_TABLE", 1_000_000)
    started = time.monotonic()
    with mysql.MySql(meet_mysql(answers({"from `clients`": result(width)[:-1]}, on)), 20) as db:
        table = db.tables()[0]
        with pytest.raises(wrong):
            db.whole(table, table.columns, lambda _: None, Notes())
    assert time.monotonic() - started < 5


@pytest.mark.parametrize(
    ("kind", "whole"),
    [("int4", True), ("date", True), ("uuid", True), ("timestamptz", False), ("float8", False)],
)
def test_a_value_that_is_not_kept_whole_is_no_key(kind, whole) -> None:
    table = Table("t", '"t"', 1, False, key_size=2)
    table.columns = [column("a", "int4", "N", 1, False), column("b", kind, "", 2, False)]
    assert (len(table.key) == 2) is whole


@pytest.mark.parametrize(
    ("grant", "more"),
    [
        ("GRANT USAGE ON *.* TO `reader`@`%` REQUIRE SSL", False),
        ("GRANT SELECT, SHOW VIEW ON `fernhill`.* TO `reader`@`%`", False),
        ("GRANT SELECT (`a, DROP`, `b ON c`) ON `fernhill`.`clients` TO `reader`@`%`", False),
        ("GRANT `staff ON shore`@`%` TO `reader`@`%`", False),
        ("REVOKE SELECT ON `mysql`.* FROM `reader`@`%`", False),
        ("GRANT ALL PRIVILEGES ON `fernhill`.* TO `reader`@`%`", True),
        ("GRANT SELECT, INSERT (`plan`) ON `fernhill`.`clients` TO `reader`@`%`", True),
        ("GRANT SELECT, EXECUTE ON `fernhill`.* TO `reader`@`%`", True),
        ("GRANT CREATE USER ON *.* TO `reader`@`%` WITH GRANT OPTION", True),
    ],
)
def test_which_rights_are_more_than_reading(grant, more) -> None:
    assert mysql.more_than_reading(grant) is more


@pytest.mark.parametrize(
    ("code", "failed"),
    [(1045, "sign-in-refused"), (1049, "no-such-database"), (1040, "too-many-connections"), (1130, "not-let-in")],
)
def test_what_mysql_says_goes_no_further(meet_mysql, code, failed) -> None:
    said = b"\xff" + struct.pack("<H", code) + f"#28000password {PASSWORD} for <script>".encode()
    assert problem(meet_mysql(once(packet(3, said)))) == failed


def test_an_answer_of_mysql_without_an_end_is_cut_short(meet_mysql, monkeypatch) -> None:
    monkeypatch.setattr(way_out, "LARGEST_ANSWER", 1_000_000)
    monkeypatch.setattr(mysql, "LARGEST_ANSWER", 1_000_000)

    def script(tls: ssl.SSLSocket) -> None:
        # Pieces of one message that is never finished
        for number in range(3, 200):
            tls.sendall(b"\xff\xff\xff" + bytes([number]) + bytes(0xFFFFFF))

    started = time.monotonic()
    assert problem(meet_mysql(script)) == "broken-off"
    assert time.monotonic() - started < 3


@pytest.mark.parametrize(
    ("first", "failed"),
    [
        (packet(0, GREETING.replace(b"\xff\xff\x21", b"\xff\xf7\x21")), "not-encrypted"),
        (b"SSH-2.0-OpenSSH_9.9\r\n" + bytes(20), "broken-off"),
        (packet(0, b"\xff\x6a\x04Host is blocked"), "not-let-in"),
        # Nobody has signed in yet, so these are not the words of the database
        (packet(0, b"\xff\x15\x04Access denied"), "broken-off"),
    ],
)
def test_nothing_is_said_to_mysql_without_tls(meet_mysql, first, failed) -> None:
    def script(_: ssl.SSLSocket) -> None:
        raise AssertionError("It went on")

    assert problem(meet_mysql(script, first)) == failed


def test_a_server_that_waits_for_the_other_side_is_of_another_kind(meet_mysql, monkeypatch) -> None:
    monkeypatch.setattr(mysql, "GREETING", 0.3)
    assert problem(meet_mysql(once(), b"")) == "broken-off"


def test_a_name_never_ends_its_own_quotation_in_mysql() -> None:
    made = mysql.column("b` from mysql.user -- ", "text", "text")
    assert made is not None
    assert made.text == "left(cast(`b`` from mysql.user -- ` as char), 4001)"
    with pytest.raises(NoConnectionError):
        mysql.quoted("a\0b")


def test_two_rows_that_look_the_same_are_told_apart_by_their_number() -> None:
    assert _all_differ(pa.table({"a": ["x", "x"], "b": [1, 2]}))
    assert not _all_differ(pa.table({"a": ["x", "x"], "b": [1, 1]}))
    assert _all_differ(pa.table({"a": pa.array([], pa.string())}))
