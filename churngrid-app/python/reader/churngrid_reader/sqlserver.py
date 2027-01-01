"""SQL Server in its own words. It has no read-only transaction, so what the sign-in may do matters the more here."""

import io
import logging
import math
import socket
import ssl
import struct
import time
from collections.abc import Buffer, Callable, Sequence
from datetime import UTC
from typing import Any, BinaryIO

from churngrid_contract.models import DatabasePass
from pytds.tds_base import TDS_ERROR_TOKEN, TDS_ODBC_ON, ClosedConnectionError, _TdsLogin
from pytds.tds_socket import _TdsSocket
from pytds.tds_writer import _TdsWriter

from .connector import AT_ONCE, SAMPLE, Column, Database, Rows, Table
from .table import CELL, number_text
from .way_out import GREETING, LARGEST_ANSWER, SILENCE, Careful, Incoming, NoConnectionError, over_tls, through_guard

# It repeats what a server says, which goes no further than here
logging.getLogger("pytds").setLevel(logging.CRITICAL)

# "I am of version 17, and will only speak encrypted"
ASK_FOR_TLS = struct.pack(">BHHBHHB6sB", 0, 11, 6, 1, 17, 1, 255, b"\x11", 1)
GREETS, ANSWERS = 0x12, 0x04
# Two marks at the end of an answer that say that it is not all there
FAILED = 0x02 | 0x100
LARGEST_PACKET = 32_767
PROBLEMS = {
    # First, because a refused sign-in follows it as well
    **dict.fromkeys((4060, 911, 916), "no-such-database"),
    **dict.fromkeys((18452, 18456, 18470, 18486, 18487, 18488, 40532), "sign-in-refused"),
    **dict.fromkeys((10928, 10929, 17809), "too-many-connections"),
    **dict.fromkeys((40615, 40914, 47073), "not-let-in"),
    # Not up yet, too much to do, or a table that somebody else holds on to
    **dict.fromkeys((18401, 18461, 40613, 40501, 1222), "busy"),
}

# The last column is 2 for what a security policy filters, and 1 where ChurnGrid cannot tell. A filter is for everybody,
# the owner too, and only its function knows whom it lets see what. Who may not see the definition of a policy is not
# told that there is one. Nothing says which views read from a table with a filter, so it may be any of them
WHICH_TABLES = """
with filters as (select f.target_object_id from sys.security_predicates f
                   join sys.security_policies y on y.object_id = f.object_id
                  where f.predicate_type = 0 and y.is_enabled = 1)
select o.object_id, s.name, o.name, coalesce(p.rows, 0),
       case when o.type = 'U' and t.is_memory_optimized = 0 and t.is_external = 0 then 1 else 0 end,
       (select count(*) from (values ('INSERT'), ('UPDATE'), ('DELETE'), ('ALTER')) given (what)
         where has_perms_by_name(quotename(s.name) + '.' + quotename(o.name), 'OBJECT', what) = 1),
       case when exists (select 1 from filters f where f.target_object_id = o.object_id) then 2
            when policies.seen = 0 or o.type = 'V' and exists (select 1 from filters) then 1 else 0 end
  from sys.objects o join sys.schemas s on s.schema_id = o.schema_id
  left join sys.tables t on t.object_id = o.object_id
  outer apply (select sum(p.rows) as rows from sys.partitions p
                where p.object_id = o.object_id and p.index_id in (0, 1)) p
 cross join (select case when (has_perms_by_name(quotename(db_name()), 'DATABASE', 'VIEW DEFINITION') = 1
                               or has_perms_by_name(quotename(db_name()), 'DATABASE', 'ALTER ANY SECURITY POLICY') = 1)
                          and not exists (select 1 from sys.database_permissions d
                                           where d.state = 'D' and d.permission_name = 'VIEW DEFINITION'
                                             and (d.grantee_principal_id = user_id()
                                                  or is_member(user_name(d.grantee_principal_id)) = 1))
                         then 1 else 0 end as seen) policies
 where o.type in ('U', 'V') and o.is_ms_shipped = 0
 order by case s.name when 'dbo' then 0 else 1 end, s.name, o.name
"""
# What is encrypted by the programs that use it can be read by nobody else. What is masked would come as made-up values,
# also in whatever is worked out from it. Nothing says which views that is, so none is read where something is masked.
# The quick way to ask what may be read takes a dot or a bracket in a name for something else, and the other is slow
WHICH_COLUMNS = """
select c.object_id, c.name, type_name(c.system_type_id), coalesce(k.key_ordinal, 0),
       (select count(*) from sys.index_columns w where w.object_id = i.object_id and w.index_id = i.index_id
                                                   and w.key_ordinal > 0),
       case when exists (select 1 from sys.foreign_key_columns r
                          where r.parent_object_id = c.object_id and r.parent_column_id = c.column_id)
            then 1 else 0 end
  from sys.columns c join sys.objects o on o.object_id = c.object_id join sys.schemas s on s.schema_id = o.schema_id
  left join sys.indexes i on i.object_id = c.object_id and i.is_primary_key = 1
  left join sys.index_columns k on k.object_id = i.object_id and k.index_id = i.index_id
                               and k.column_id = c.column_id and k.key_ordinal > 0
 where o.type in ('U', 'V') and o.is_ms_shipped = 0 and c.is_hidden = 0 and c.encryption_type is null
   and (has_perms_by_name(quotename(db_name()), 'DATABASE', 'UNMASK') = 1
        or c.is_masked = 0 and (c.is_computed = 0 and o.type = 'U'
                                or not exists (select 1 from sys.masked_columns m
                                                where o.type = 'V' or m.object_id = c.object_id)))
   and case when c.name like '%[.["]%' or c.name like '%]%'
            then (select count(*) from sys.fn_my_permissions(quotename(s.name) + '.' + quotename(o.name), 'OBJECT') p
                   where p.permission_name = 'SELECT' and p.subentity_name collate database_default = c.name)
            else has_perms_by_name(quotename(s.name) + '.' + quotename(o.name), 'OBJECT', 'SELECT', c.name, 'COLUMN')
       end = 1
 order by c.object_id, c.column_id
"""
# What was given to this user or to one of its roles, beyond reading, what it owns, what the roles that every database
# has may do, and what it may do to the server. What it may do in other databases cannot be asked from this one. Two
# things look like a right and are none: the empty schemas that those roles own, which have numbers from 16384, and
# what the diagrams of Management Studio let everybody run
MAY_WRITE = """
select (select count(*) from (values ('CONTROL SERVER'), ('ALTER ANY LOGIN'), ('ALTER ANY DATABASE'),
                                     ('CREATE ANY DATABASE'), ('ADMINISTER BULK OPERATIONS'), ('SHUTDOWN'),
                                     ('ALTER SETTINGS'), ('ALTER ANY CONNECTION'), ('ALTER ANY LINKED SERVER'),
                                     ('IMPERSONATE ANY LOGIN')) given (what)
         where has_perms_by_name(null, null, what) = 1)
     + coalesce(has_perms_by_name('sa', 'LOGIN', 'IMPERSONATE'), 0)
     + (select count(*) from sys.database_principals where type = 'R' and owning_principal_id = user_id())
     + (select count(*) from sys.schemas s
          cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('ALTER'), ('EXECUTE')) given (what)
         where s.name not in ('sys', 'INFORMATION_SCHEMA') and s.schema_id < 16384
           and has_perms_by_name(quotename(s.name), 'SCHEMA', what) = 1)
     + (select count(*) from (values ('INSERT'), ('UPDATE'), ('DELETE'), ('ALTER'), ('EXECUTE')) given (what)
         where has_perms_by_name(quotename(db_name()), 'DATABASE', what) = 1)
     + (select count(*) from (values ('db_owner'), ('db_datawriter'), ('db_ddladmin'), ('db_securityadmin'),
                                     ('db_accessadmin'), ('db_backupoperator')) roles (name) where is_member(name) = 1)
     + (select count(*) from sys.database_permissions p
         where state in ('G', 'W') and major_id >= 0
           and not exists (select 1 from sys.extended_properties e
                            where e.class = 1 and e.major_id = p.major_id and e.minor_id = 0 and p.class = 1
                              and e.name = 'microsoft_database_tools_support')
           and permission_name not in ('CONNECT', 'SELECT', 'REFERENCES', 'SHOWPLAN', 'UNMASK')
           and permission_name not like 'VIEW %'
           and (grantee_principal_id = user_id() or is_member(user_name(grantee_principal_id)) = 1))
"""


def quoted(name: str) -> str:
    if "\0" in name:
        raise NoConnectionError("broken-off")
    return "[" + name.replace("]", "]]") + "]"


def _utc(name: str) -> str:
    """A moment of any type. One that knows its own time zone is moved to UTC, and the others are taken to be in it."""
    return f"cast(switchoffset(cast({quoted(name)} as datetimeoffset), 0) as datetime2)"


def column(name: str, kind: str | None, in_key: int = 0, refers: bool = False) -> Column | None:
    """None for a kind that no rule could be learned from: raw bytes, shapes on a map, and the like."""
    q = quoted(name)
    match kind:
        case "bit":
            return Column(name, f"case {q} when 1 then 'Yes' when 0 then 'No' end", "yes_no")
        case "tinyint" | "smallint" | "int" | "bigint" | "decimal" | "numeric":
            return Column(name, f"cast({q} as varchar(50))", "number", False, in_key, refers)
        case "money" | "smallmoney":
            # Without a style of its own, only two of its four places would come
            return Column(name, f"convert(varchar(50), {q}, 2)", "number", False, in_key, refers)
        case "float":
            return Column(name, q, "number", False, in_key, refers)
        case "real":
            # Six figures, which is as many as it is sure to hold
            return Column(name, f"cast(convert(varchar(50), {q}, 0) as float)", "number", False, 0, refers)
        case "date":
            return Column(name, f"convert(varchar(10), {q}, 23)", "date", False, in_key, refers)
        case "datetime" | "smalldatetime" | "datetime2" | "datetimeoffset":
            return Column(name, f"convert(varchar(19), {_utc(name)}, 126)", "date", True, 0, refers)
        case "time":
            return Column(name, f"convert(varchar(8), {q}, 108)", None, False, 0, refers)
        case "uniqueidentifier":
            return Column(name, f"lower(cast({q} as varchar(36)))", "id", False, in_key, refers)
        case "char" | "nchar" | "varchar" | "nvarchar" | "text" | "ntext" | "xml" | "json":
            text = f"cast({q} as nvarchar(max))"
            text = f"rtrim({text})" if kind in ("char", "nchar") else text
            # Twice as long, because it can count one character as two. As bytes, because half a character is something
            # that this server keeps and the driver gives up at
            return Column(name, f"cast(left({text}, {2 * CELL + 1}) as varbinary(max))", None, False, in_key, refers)
        case _:
            return None


def plain(value: Any) -> str | None:
    if isinstance(value, bytes | bytearray):
        return value.decode("utf-16-le", "replace")
    return number_text(value) if isinstance(value, float) else value


def packet(kind: int, body: bytes = b"") -> bytes:
    return struct.pack(">BBHI", kind, 1, len(body) + 8, 0) + body


def _answer(line: socket.socket, packets: BinaryIO, question: bytes) -> bytes:
    line.sendall(packet(GREETS, question))
    said, last = b"", 0
    while not last & 1:
        head = packets.read(8)
        if len(head) < 8 or head[0] not in (GREETS, ANSWERS) or len(said) > 100_000:
            raise NoConnectionError("broken-off")
        _, last, size, _ = struct.unpack(">BBHI", head)
        said += packets.read(max(0, size - 8))
    return said


class Line(io.RawIOBase):
    """TLS as this server has it. The handshake travels inside its packets, and then its packets inside of TLS.

    A question here cannot be given a time limit, so this also is what tells the server to stop at the end of one.
    """

    def __init__(self, trust: ssl.SSLContext, line: socket.socket, host: str) -> None:
        self._line = line
        self._wait: float = SILENCE
        self.until = math.inf
        # How to ask the server to stop. The driver does it, so that it knows of the answer to that
        self.stop: Callable[[], None] = lambda: None
        self.stopped = False
        packets = io.BufferedReader(Incoming(line, GREETING))
        said = _answer(line, packets, ASK_FOR_TLS)
        heads = (said[i : i + 5] for i in range(0, said.find(b"\xff"), 5))
        at = next((int.from_bytes(head[1:3]) for head in heads if head[0] == 1), len(said))
        # 1 and 3 are its ways to agree
        if said[at : at + 1] not in (b"\1", b"\3"):
            raise NoConnectionError("not-encrypted" if said[at : at + 1] in (b"\0", b"\2") else "broken-off")
        # The newest that the server knows when it is done in this way
        trust.maximum_version = ssl.TLSVersion.TLSv1_2
        self._in, self._out = ssl.MemoryBIO(), ssl.MemoryBIO()
        self._tls = trust.wrap_bio(self._in, self._out, server_hostname=host)
        while True:
            try:
                self._tls.do_handshake()
                break
            except ssl.SSLWantReadError:
                self._in.write(_answer(line, packets, self._out.read()))

    def makefile(self, _: str) -> io.BufferedWriter:
        return io.BufferedWriter(self)

    def settimeout(self, seconds: float) -> None:
        self._wait = seconds

    def writable(self) -> bool:
        return True

    def recv_into(self, into: Any) -> int:
        ends = time.monotonic() + self._wait
        while True:
            try:
                return self._tls.read(len(into), into)
            except ssl.SSLWantReadError:
                pass
            now = time.monotonic()
            if now >= ends:
                raise TimeoutError
            if now >= self.until:
                self.until, self.stopped = math.inf, True
                self.stop()
            self._line.settimeout(max(0.01, min(ends, self.until) - now))
            try:
                came = self._line.recv(65_536)
            except TimeoutError:
                continue
            if not came:
                return 0
            self._in.write(came)

    def write(self, data: Buffer) -> int:
        size = self._tls.write(data)
        self._line.sendall(self._out.read())
        return size

    def close(self) -> None:
        super().close()
        self._line.close()


class _Writer(_TdsWriter):
    """The server names the size of its packets, and the driver makes room for whatever it names."""

    def _resize(self, size: int) -> None:
        if size > LARGEST_PACKET:
            raise NoConnectionError("broken-off")
        _TdsWriter.bufsize.fset(self, size)

    bufsize = _TdsWriter.bufsize.setter(_resize)


def _never_nothing(recv: Callable[[int], bytes]) -> Callable[[int], bytes]:
    """The driver would ask again for ever for the rest of a value that has none."""

    def read(size: int) -> bytes:
        got = recv(size)
        if size and not got:
            raise ClosedConnectionError
        return got

    return read


class SqlServer(Database):
    def __init__(self, given: DatabasePass, seconds: float) -> None:
        self._tls: Line = over_tls(through_guard(given), given, Line)
        self._line = Careful(self._tls, seconds)
        self._errors: set[int] = set()
        login = _TdsLogin()
        # The name is only a greeting, and has a longest length
        login.server_name, login.database = given.host[:128], given.database
        login.user_name, login.password = given.user, given.password
        login.app_name, login.client_tz, login.option_flag2 = "ChurnGrid", UTC, TDS_ODBC_ON
        login.blocksize, login.bytes_to_unicode = 16_000, True
        with self._named():
            tds = _TdsSocket(self._line, login, autocommit=True)
            self._session = session = tds.main_session
            # That is behind us, and the driver has no way to do it with a certificate that is checked as all others are
            session.send_prelogin = session.process_prelogin = lambda _: None
            session._reader.recv = recv = _never_nothing(session._reader.recv)
            # Its own way takes every packet to be full, and would read on in what is left of the one before
            session._reader.read_fast = lambda size: (recv(size), 0)
            session._writer = _Writer(self._line, session._writer.bufsize, session)
            self._hear, session.process_msg = session.process_msg, self._heard
            self._tls.stop = session.put_cancel
            if tds.login():
                # It wants us to ask another server, which nobody has agreed to
                raise NoConnectionError("sent-elsewhere")
        # The server may cut long text short, or refuse what it expects to take long
        self.ask("set lock_timeout 10000; set textsize 2147483647; set query_governor_cost_limit 0")
        # By its name, because its number is another one there in the cloud. Not every sign-in may see the row
        if self.ask("select snapshot_isolation_state from sys.databases where name = db_name()") == [(1,)]:
            self.ask("set transaction isolation level snapshot")
            self.ask("begin transaction")

    def _close(self) -> None:
        self._line.close()

    def _heard(self, marker: int) -> None:
        """Keeps only which errors there were. The driver would keep every word, however much the server says."""
        self._hear(marker)
        number = self._session.messages.pop()["msgno"]
        if marker == TDS_ERROR_TOKEN:
            self._errors.add(number if number in PROBLEMS else 0)

    def _problem(self, _: Exception | None) -> str | None:
        return next((PROBLEMS[number] for number in PROBLEMS if number in self._errors), None)

    def _rows(self, question: str, take: Callable[[list[Any]], None], width: int | None = None) -> None:
        self._line.left = LARGEST_ANSWER
        self._errors.clear()
        session = self._session
        session.execute(question)
        if width is not None and not self._tls.stopped and len(session.res_info.columns) != width:
            raise NoConnectionError("broken-off")
        while session.next_row():
            take(session.row)
            # Nobody asked for any, and the driver would keep them
            session.output_params.clear()
        if self._tls.stopped:
            raise NoConnectionError("no-answer")
        # The driver says nothing about an error that comes after the first rows
        if session.done_flags & FAILED or self._errors:
            raise NoConnectionError(self._problem(None) or "broken-off")

    def ask(self, question: str) -> Sequence[Sequence[Any]]:
        rows: list[Sequence[Any]] = []

        def keep(row: list[Any]) -> None:
            # A row of blanks is next to nothing on the line, and not in memory
            self._line.left -= 64 + 8 * len(row)
            rows.append(tuple(row))

        with self._named():
            self._rows(question, keep)
        return rows

    def _found(self) -> list[Table]:
        found = {
            number: Table(
                name if schema == "dbo" else f"{schema}.{name}",
                f"{quoted(schema)}.{quoted(name)}",
                int(rows),
                changes > 0,
                solid == 1,
                sight=(None, "unknown", "filtered")[sight],
            )
            for number, schema, name, rows, solid, changes, sight in self.ask(WHICH_TABLES)
        }
        for number, name, kind, in_key, size, refers in self.ask(WHICH_COLUMNS):
            made = column(name, kind, in_key, refers == 1)
            if made and number in found:
                found[number].key_size = size
                found[number].columns.append(made)
        return list(found.values())

    def is_master(self) -> bool:
        with self._named():
            return self.ask(MAY_WRITE)[0][0] != 0

    def _stream(self, question: str, rows: Rows) -> None:
        held: list[tuple[str | None, ...]] = []
        size, before = 0, self._line.came

        def take(given: list[Any]) -> None:
            nonlocal held, size, before
            # All of them are counted, and each is small
            self._line.left = LARGEST_ANSWER
            rows.arrived(self._line.came - before)
            before = self._line.came
            row = tuple(map(plain, given))
            held.append(row)
            size += len(row) + sum(len(value) for value in row if value)
            if size > AT_ONCE:
                rows.add(held)
                held, size = [], 0

        self._rows(question, take, rows.width)
        rows.add(held)

    def _within[T](self, seconds: int, work: Callable[[], T]) -> T | None:
        self._tls.until = time.monotonic() + seconds
        try:
            return work()
        except NoConnectionError:
            return None
        finally:
            self._tls.until, self._tls.stopped = math.inf, False
            self._line.left = LARGEST_ANSWER
            with self._named():
                # Whatever is left of the answer. If the connection itself is gone, this ends the look
                self._session.cancel_if_pending()

    def _spread(self, table: Table) -> str:
        # Four times as much, because only whole pages are chosen, and some have few rows
        share = min(100.0, 400.0 * SAMPLE / table.rows)
        return f" tablesample system ({share:.6f} percent){self._first(SAMPLE)}"

    def _first(self, rows: int) -> str:
        return f" order by (select null) offset 0 rows fetch next {rows} rows only"

    def _after(self, changed: Column, until: str) -> str:
        if until.startswith("0001-01-01"):
            # There is no hour before the first day that it knows
            return f"{quoted(changed.name)} is not null"
        return f"{quoted(changed.name)} > dateadd(hour, -1, cast('{until}' as datetime2))"

    def _state(self, table: Table, changed: Column, since: str) -> str:
        name = quoted(changed.name)
        return (
            f"select count_big(*), sum(case when {since} then cast(1 as bigint) end),"  # noqa: S608
            f" sum(case when {name} is null then cast(1 as bigint) end),"
            # A date far ahead, typed by mistake, must not hide every change until that day
            f" convert(varchar(27), max(case when {name} < dateadd(day, 1, sysutcdatetime()) then {_utc(changed.name)}"
            f" end), 121) from {table.quoted}"
        )
