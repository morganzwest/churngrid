"""SQL Server as a small stand-in. The real one needs 2 GB, and is asked in `packages/sources/test/sqlserver.test.ts`."""

import json
import socket
import ssl
import struct
import threading
import time
import tracemalloc
from collections.abc import Callable, Iterator

import pytest
from churngrid_contract.models import DatabasePass
from pydantic import AnyUrl
from test_database import HOST, PASSWORD, certificate  # noqa: F401

from churngrid_reader import connector, sqlserver, way_out
from churngrid_reader.database import connect
from churngrid_reader.refusal import RefusedError
from churngrid_reader.sqlserver import ANSWERS, GREETS, SqlServer, packet
from churngrid_reader.table import Notes
from churngrid_reader.way_out import NoConnectionError

DONE, STOPPED = 0x00, 0x20
STOP = 6
AGREES = bytes([1, 0, 6, 0, 1, 255, 1])


def text(value: str) -> bytes:
    return value.encode("utf-16-le")


def done(status: int = DONE) -> bytes:
    return struct.pack("<BHHQ", 0xFD, status, 0, 0)


def error(number: int, said: str = f"Password {PASSWORD} for <script>") -> bytes:
    body = struct.pack("<iBBH", number, 1, 14, len(said)) + text(said) + b"\0\0" + struct.pack("<i", 1)
    return b"\xaa" + struct.pack("<H", len(body)) + body


def signed_in(name: str = "SQL") -> bytes:
    body = b"\x01\x74\x00\x00\x04" + bytes([len(name)]) + text(name) + bytes([16, 0, 0, 0])
    return b"\xad" + struct.pack("<H", len(body)) + body + done()


class Plain(str):
    """Text with one byte for each letter, as this server has it for numbers and dates that are asked for as text."""


def result(names: list[str], rows: list[tuple]) -> bytes:
    """Whole numbers, text of both kinds, and bytes. The kind of a column is that of its first value."""
    out = b"\x81" + struct.pack("<H", len(names))
    for name, value in zip(names, rows[0], strict=True):
        kind = {
            int: b"\x26\x08",
            str: b"\xe7\x40\x1f" + bytes(5),
            Plain: b"\xa7\x40\x1f\x09\x04\xd0\x00\x34",
            bytes: b"\xa5\x40\x1f",
        }[type(value)]
        out += bytes(4) + b"\x01\x00" + kind + bytes([len(name)]) + text(name)
    for row in rows:
        out += b"\xd1"
        for value in row:
            if isinstance(value, int):
                out += b"\x08" + struct.pack("<q", value)
            else:
                data = value.encode() if isinstance(value, Plain) else text(value) if isinstance(value, str) else value
                out += struct.pack("<H", len(data)) + data
    return out + done()


class Server:
    """What it hears, and what it says to that."""

    def __init__(self, line: socket.socket, file: str) -> None:
        self._line = line
        trust = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        trust.load_cert_chain(file)
        self._in, self._out = ssl.MemoryBIO(), ssl.MemoryBIO()
        self._tls = trust.wrap_bio(self._in, self._out, server_side=True)
        while True:
            try:
                self._tls.do_handshake()
                break
            except ssl.SSLWantReadError:
                if said := self._out.read():
                    line.sendall(packet(GREETS, said))
                self._in.write(hear(line)[1])
        line.sendall(packet(GREETS, self._out.read()))

    def recv(self, size: int) -> bytes:
        while True:
            try:
                return self._tls.read(size)
            except ssl.SSLWantReadError:
                came = self._line.recv(65_536)
                if not came:
                    raise OSError from None
                self._in.write(came)

    def raw(self, data: bytes) -> None:
        self._tls.write(data)
        self._line.sendall(self._out.read())

    def hears(self) -> tuple[int, str]:
        kind, said = hear(self)
        # What comes before a question says which transaction it belongs to
        return kind, said[22:].decode("utf-16-le", "replace")

    def says(self, *tokens: bytes) -> None:
        said = b"".join(tokens)
        for at in range(0, len(said), 4000):
            piece, last = said[at : at + 4000], at + 4000 >= len(said)
            self.raw(struct.pack(">BBHI", ANSWERS, last, len(piece) + 8, 0) + piece)


def hear(line) -> tuple[int, bytes]:
    said, last, kind = b"", 0, 0
    while not last & 1:
        head = exactly(line, 8)
        kind, last, size, _ = struct.unpack(">BBHI", head)
        said += exactly(line, size - 8)
    return kind, said


def exactly(line, size: int) -> bytes:
    out = b""
    while len(out) < size:
        came = line.recv(size - len(out))
        if not came:
            raise OSError
        out += came
    return out


type Script = Callable[[Server], None]


def through(guard: socket.socket, authority: str | None = None) -> DatabasePass:
    return DatabasePass(
        kind="sqlserver",
        host=HOST,
        port=1433,
        database="fernhill",
        user="reader",
        password=PASSWORD,
        authority=authority,
        guard=AnyUrl(f"http://127.0.0.1:{guard.getsockname()[1]}"),
        token="made-up",  # noqa: S106
    )


@pytest.fixture
def meet(certificate) -> Iterator[Callable[..., DatabasePass]]:  # noqa: F811
    """Stands in for the guard and the server. `script` begins once it was told who asks."""
    authority, file = certificate
    listening: list[socket.socket] = []
    wrong: list[AssertionError] = []

    def start(script: Script, first: bytes = packet(ANSWERS, AGREES)) -> DatabasePass:
        server = socket.create_server(("127.0.0.1", 0))
        listening.append(server)

        def run() -> None:
            line, _ = server.accept()
            try:
                asked = b""
                while not asked.endswith(b"\r\n\r\n"):
                    asked += line.recv(1)
                line.sendall(b"HTTP/1.1 200 Connected\r\n\r\n")
                assert hear(line)[1] == sqlserver.ASK_FOR_TLS
                line.sendall(first)
                tls = Server(line, file)
                kind, who = hear(tls)
                assert kind == 0x10 and text("reader") in who
                script(tls)
            except OSError:
                pass
            except AssertionError as error:
                wrong.append(error)
            finally:
                line.close()

        threading.Thread(target=run, daemon=True).start()
        return through(server, authority)

    yield start
    for server in listening:
        server.close()
    assert not wrong


def problem(given: DatabasePass) -> str:
    found = connect({"do": "connect", "database": given.model_dump(mode="json")}, lambda _: None)
    assert PASSWORD not in json.dumps(found)
    assert set(found) == {"failed"}
    return found["failed"]


def once(*pieces: bytes) -> Script:
    def script(server: Server) -> None:
        for piece in pieces:
            server.raw(piece)
        server.recv(1000)
        time.sleep(3)

    return script


def answers(say: Callable[[str], bytes | None]) -> Script:
    """Signs in, then answers each question. None is an answer that never comes."""

    def script(server: Server) -> None:
        server.says(signed_in())
        while True:
            kind, question = server.hears()
            if kind == STOP:
                server.says(done(STOPPED))
            elif (said := say(question)) is not None:
                server.says(said)

    return script


def fernhill(question: str) -> bytes | None:
    if "snapshot_isolation_state" in question:
        return result(["state"], [(1,)])
    if "sys.partitions" in question:
        return result(
            ["id", "schema", "name", "rows", "solid", "changes", "sight"],
            [(1, "dbo", "clients", 3, 1, 0, 0), (2, "sales", "or]ders", 9, 1, 0, 2), (3, "dbo", "slow", 1, 0, 0, 1)],
        )
    if "sys.columns" in question:
        rows = [(1, "id", "int", 1, 1, 0), (1, "name", "nvarchar", 0, 1, 0), (2, "no", "int", 1, 1, 0)]
        rows += [(2, "id", "int", 0, 1, 1), (2, "shape", "geometry", 0, 1, 0), (3, "n", "int", 0, 0, 0)]
        return result(["id", "name", "kind", "key", "size", "refers"], rows)
    if "[dbo].[clients]" in question:
        rows = [(Plain("1"), text("Harbour 😀")), (Plain("2"), b"\x3d\xd8"), (Plain("3"), b"")]
        return result(["", ""], rows)
    if "[sales].[or]]ders]" in question:
        return result(["", ""], [(Plain(n), Plain(7)) for n in range(1, 10)])
    if "[slow]" in question:
        return error(1222) + done(0x02)
    if "'EXECUTE'" in question:
        return result([""], [(0,)])
    return done()


def test_a_database_is_looked_at(meet) -> None:
    given = meet(answers(fernhill))
    found = connect({"do": "connect", "database": given.model_dump(mode="json")}, lambda _: None)["found"]
    assert [(t["name"], t["rows"]) for t in found["tables"]] == [("clients", 3), ("sales.or]ders", 9)]
    # Half a character is kept as a mark, and does not end the copy
    assert found["tables"][0]["first_rows"] == [["1", "Harbour 😀"], ["2", "\ufffd"], ["3", None]]
    assert [c["type"] for c in found["tables"][1]["columns"]] == ["id", "id"]
    assert [t["name"] for t in found["left_out"]] == ["slow"]
    assert found["can_write"] is False
    # Where it is sure that no row is hidden, nothing is said
    assert [t.get("sight") for t in found["tables"]] == [None, "filtered"]


def test_a_table_has_an_end(meet, monkeypatch) -> None:
    monkeypatch.setattr(connector, "LARGEST_TABLE", 1_000_000)
    many = result(["", ""], [("7", b"x" * 2000)] * 1000)
    with SqlServer(meet(answers(lambda q: many if "[dbo].[clients]" in q else fernhill(q))), 20) as db:
        table = db.tables()[0]
        with pytest.raises(RefusedError):
            db.whole(table, table.columns, lambda _: None, Notes())


@pytest.mark.parametrize("status", [0x02, 0x100, DONE])
def test_an_answer_that_fails_half_way_is_not_all_of_it(meet, status) -> None:
    whole = result(["", ""], [(str(n), text("x")) for n in range(5)])
    some = whole[: -len(done())] + error(1222) + done(status)
    with SqlServer(meet(answers(lambda q: some if "[dbo].[clients]" in q else fernhill(q))), 20) as db:
        table = db.tables()[0]
        with pytest.raises(NoConnectionError, match="busy"):
            db.whole(table, table.columns, lambda _: None, Notes())


def test_an_answer_has_the_columns_that_were_asked_for(meet) -> None:
    other = result([""], [(1,)])
    with SqlServer(meet(answers(lambda q: other if "[dbo].[clients]" in q else fernhill(q))), 20) as db:
        table = db.tables()[0]
        with pytest.raises(NoConnectionError, match="broken-off"):
            db.whole(table, table.columns, lambda _: None, Notes())


def test_a_sign_in_that_may_change_a_table_is_told_apart(meet) -> None:
    def say(question: str) -> bytes | None:
        if "sys.partitions" in question:
            return result([""] * 7, [(1, "dbo", "clients", 3, 1, 1, 1)])
        return fernhill(question)

    with SqlServer(meet(answers(say)), 20) as db:
        assert [(t.can_write, t.sight) for t in db.tables()] == [(True, "unknown")]


def test_a_server_that_drips_is_left_after_a_while(meet) -> None:
    def drip(server: Server) -> None:
        server.raw(packet(ANSWERS, bytes(3000))[:8])
        while True:
            server.raw(b"x")
            time.sleep(0.01)

    given = meet(drip)
    started = time.monotonic()
    with pytest.raises(NoConnectionError, match="broken-off"):
        SqlServer(given, 0.5)
    assert time.monotonic() - started < 3


def test_a_question_that_takes_too_long_is_stopped_and_the_next_one_answered(meet) -> None:
    say = lambda q: None if "never" in q else result([""], [(7,)])  # noqa: E731
    with SqlServer(meet(answers(say)), 30) as db:
        started = time.monotonic()
        assert db._within(1, lambda: db.ask("select never")) is None
        assert 0.9 < time.monotonic() - started < 3
        assert db._within(1, lambda: db.ask("select 7")) == [(7,)]


def test_an_answer_that_was_ready_as_it_was_told_to_stop_is_not_taken_for_the_next(meet) -> None:
    def script(server: Server) -> None:
        server.says(signed_in())
        while True:
            kind, question = server.hears()
            if kind == STOP:
                server.says(result([""], [(1,)]))
                server.says(done(STOPPED))
            elif "never" not in question:
                last = question.split()[-1]
                server.says(result([""], [(int(last) if last.isdigit() else 0,)]))

    with SqlServer(meet(script), 30) as db:
        assert db._within(1, lambda: db.ask("select never")) is None
        assert db.ask("select 22") == [(22,)]
        assert db.ask("select 23") == [(23,)]


@pytest.mark.parametrize(
    "script",
    [
        lambda _: None,
        once(packet(ANSWERS, bytes(range(255, -1, -1)) * 10)),
        once(b"\x04\x01\xff\xff\0\0\0\0" + bytes(70_000)),
        # More columns than there are, and a value without an end
        once(packet(ANSWERS, signed_in() + b"\x81\xff\x7f" + bytes(3000))),
        answers(
            lambda _: b"\x81\x01\x00" + bytes(4) + b"\x01\x00\xa5\xff\xff\x00\xd1" + struct.pack("<QI", 5, 2**32 - 1)
        ),
        answers(lambda _: b"\xd1\x01"),
    ],
)
def test_nonsense_is_a_broken_connection(meet, script) -> None:
    started = time.monotonic()
    assert problem(meet(script)) in ("broken-off", "no-answer", "sign-in-refused")
    assert time.monotonic() - started < 4


@pytest.mark.parametrize(
    ("said", "failed"),
    [
        (error(18456), "sign-in-refused"),
        # It says both when only the name of the database is wrong
        (error(4060) + error(18456), "no-such-database"),
        (error(17809), "too-many-connections"),
        (error(40615), "not-let-in"),
        (error(40613), "busy"),
        (error(50000), "broken-off"),
    ],
)
def test_what_it_says_goes_no_further(meet, said, failed) -> None:
    assert problem(meet(once(packet(ANSWERS, said + done(0x02))))) == failed


@pytest.mark.parametrize("first", [b"\x04\x01\xff\xff\0\0\0\0", packet(ANSWERS, AGREES)])
def test_a_greeting_has_an_end(monkeypatch, first) -> None:
    monkeypatch.setattr(sqlserver, "GREETING", 0.5)
    listening = socket.create_server(("127.0.0.1", 0))

    def drip() -> None:
        line, _ = listening.accept()
        asked = b""
        while not asked.endswith(b"\r\n\r\n"):
            asked += line.recv(1)
        try:
            line.sendall(b"HTTP/1.1 200 Connected\r\n\r\n" + first)
            while True:
                # Which is one more letter of a long message, or a message with nothing in it
                line.sendall(b"x" if first[2] == 0xFF else packet(GREETS))
                time.sleep(0.05)
        except OSError:
            line.close()

    threading.Thread(target=drip, daemon=True).start()
    started = time.monotonic()
    assert problem(through(listening)) == "broken-off"
    assert time.monotonic() - started < 3
    listening.close()


def test_rows_of_blanks_take_no_more_room_than_others(meet, monkeypatch) -> None:
    monkeypatch.setattr(sqlserver, "LARGEST_ANSWER", 1_000_000)
    blanks = result([""] * 8, [tuple("x" * 8)])
    blanks = blanks[: blanks.index(b"\xd1")] + b"\xd2\xff" * 450_000 + done()
    given = meet(answers(lambda question: blanks if "sys.partitions" in question else fernhill(question)))
    tracemalloc.start()
    try:
        assert problem(given) == "broken-off"
        assert tracemalloc.get_traced_memory()[1] < 15_000_000
    finally:
        tracemalloc.stop()


def test_a_server_does_not_choose_how_much_room_is_made(meet) -> None:
    size = "1500000000"
    body = b"\x04" + bytes([len(size)]) + text(size) + b"\0"
    given = meet(once(packet(ANSWERS, b"\xe3" + struct.pack("<H", len(body)) + body + signed_in())))
    with pytest.raises(NoConnectionError, match="broken-off"):
        SqlServer(given, 3)


def test_what_a_server_says_is_not_kept(meet) -> None:
    said = error(3621, "") * 100_000 + error(18456) + done(0x02)
    started = time.monotonic()
    assert problem(meet(lambda server: server.says(said) or server.recv(10))) == "sign-in-refused"
    assert time.monotonic() - started < 10


def test_it_is_not_led_to_another_server(meet) -> None:
    elsewhere = b"\xe3\x17\x00\x14\x12\x00\x00\x99\x05\x06\x00" + text("evil.x") + b"\0\0"
    assert problem(meet(once(packet(ANSWERS, elsewhere + signed_in())))) == "sent-elsewhere"


def test_an_answer_without_an_end_is_cut_short(meet, monkeypatch) -> None:
    monkeypatch.setattr(way_out, "LARGEST_ANSWER", 1_000_000)
    monkeypatch.setattr(sqlserver, "LARGEST_ANSWER", 1_000_000)

    def script(server: Server) -> None:
        while True:
            server.raw(b"\x04\x00\x0f\xa0\0\0\0\0" + error(5701, "x" * 1980)[:3992].ljust(3992, b"\xab"))

    started = time.monotonic()
    assert problem(meet(script)) == "broken-off"
    assert time.monotonic() - started < 4


@pytest.mark.parametrize(
    ("first", "failed"),
    [
        (packet(ANSWERS, AGREES[:-1] + b"\x02"), "not-encrypted"),
        (packet(ANSWERS, AGREES[:-1] + b"\x00"), "not-encrypted"),
        (packet(ANSWERS, AGREES[:-1]), "broken-off"),
        (packet(ANSWERS, b""), "broken-off"),
        (b"SSH-2.0-OpenSSH_9.9\r\n", "broken-off"),
        (b"\x04\x00\xff\xff\0\0\0\0" + bytes(200_000), "broken-off"),
    ],
)
def test_nothing_is_said_without_tls(meet, first, failed) -> None:
    def script(_: Server) -> None:
        raise AssertionError("It went on")

    assert problem(meet(script, first)) == failed


def test_a_name_never_ends_its_own_quotation() -> None:
    made = sqlserver.column("b] from sys.sql_logins -- ", "int")
    assert made is not None
    assert made.text == "cast([b]] from sys.sql_logins -- ] as varchar(50))"
    with pytest.raises(NoConnectionError):
        sqlserver.quoted("a\0b")


@pytest.mark.parametrize(
    ("kind", "text"),
    [
        ("money", "convert(varchar(50), [a], 2)"),
        ("float", "[a]"),
        ("real", "cast(convert(varchar(50), [a], 0) as float)"),
        ("date", "convert(varchar(10), [a], 23)"),
        ("datetime", "convert(varchar(19), cast(switchoffset(cast([a] as datetimeoffset), 0) as datetime2), 126)"),
        ("nchar", "cast(left(rtrim(cast([a] as nvarchar(max))), 8001) as varbinary(max))"),
        ("geography", None),
        # A type of somebody's own, which has no name among those of the server
        (None, None),
    ],
)
def test_a_column_as_text(kind, text) -> None:
    made = sqlserver.column("a", kind, 1)
    assert (made and made.text) == text


def test_a_value_that_is_cut_short_is_no_key() -> None:
    table = connector.Table("t", "[t]", 1, False, key_size=2)
    for kind, usable in [("int", True), ("date", True), ("datetime2", False), ("time", False), ("real", False)]:
        table.columns = [sqlserver.column("a", "int", 1), sqlserver.column("b", kind, 2)]
        assert (len(table.key) == 2) is usable


def test_what_changed_is_asked_for_an_hour_earlier() -> None:
    db, changed = object.__new__(SqlServer), sqlserver.column("a]", "datetime")
    assert (
        db._after(changed, "2026-01-02 03:04:05.6")
        == "[a]]] > dateadd(hour, -1, cast('2026-01-02 03:04:05.6' as datetime2))"
    )
    # Before that there is nothing
    assert db._after(changed, "0001-01-01 00:00:00") == "[a]]] is not null"


def test_a_real_table_is_sampled_all_over() -> None:
    table = connector.Table("t", "[dbo].[t]", 800_000, False)
    assert SqlServer._spread(object.__new__(SqlServer), table).startswith(
        " tablesample system (1.000000 percent) order by"
    )
