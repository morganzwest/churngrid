"""MySQL and MariaDB in their own words. Everything is asked inside one read-only transaction."""

import re
import ssl
from collections.abc import Callable, Sequence
from typing import Any

from churngrid_contract.models import DatabasePass
from pymysql import connections
from pymysql.converters import encoders
from pymysql.cursors import SSCursor
from pymysql.err import MySQLError

from .connector import AT_ONCE, SAMPLE, Column, Database, Rows, Table
from .table import CELL
from .way_out import GREETING, LARGEST_ANSWER, Careful, NoConnectionError, over_tls, through_guard

PROBLEMS = {
    # A way of signing in that the driver does not know, a password that ran out, and an account that is locked
    **dict.fromkeys((1045, 1251, 1698, 1820, 1862, 2059, 2061, 3118, 3955, 4150, 4151), "sign-in-refused"),
    **dict.fromkeys((1044, 1049), "no-such-database"),
    **dict.fromkeys((1040, 1203, 1226), "too-many-connections"),
    **dict.fromkeys((1129, 1130), "not-let-in"),
    2026: "not-encrypted",
}
# All that a server can have to say before anything is encrypted. Whoever says more in the clear is somebody else
IN_THE_CLEAR = (1040, 1129, 1130, 1203, 2026)
# How many places in a large table the sample is taken from
PLACES = 40

WHICH_TABLES = """
select table_name, table_type, coalesce(table_rows, 0) from information_schema.tables
 where table_schema = database() and table_type in ('BASE TABLE', 'SYSTEM VERSIONED', 'VIEW')
 order by table_name
"""
WHICH_COLUMNS = """
select table_name, column_name, data_type, column_type, privileges from information_schema.columns
 where table_schema = database() order by table_name, ordinal_position
"""
WHICH_KEYS = """
select table_name, column_name, seq_in_index from information_schema.statistics
 where table_schema = database() and index_name = 'PRIMARY'
"""
WHICH_REFER = """
select table_name, column_name from information_schema.key_column_usage
 where table_schema = database() and referenced_table_name is not null
"""
# Those of MariaDB that this user has itself. Whatever belongs to one of them comes with it
MY_ROLES = "select role_name from information_schema.applicable_roles where grantee = current_user()"
# What may be granted to somebody who only reads. With anything else a change can be made, if only by a roundabout way
READING = {
    *("USAGE", "SELECT", "SHOW VIEW", "SHOW DATABASES", "SHOW_ROUTINE", "CREATE TEMPORARY TABLES", "LOCK TABLES"),
    *("PROCESS", "REPLICATION CLIENT", "BINLOG MONITOR", "SLAVE MONITOR", "REPLICA MONITOR"),
}
NAME = re.compile(r"`(?:[^`]|``)*`|\(.*?\)")
WHOLE = ("tinyint", "smallint", "mediumint", "int", "bigint")
# No rule could be learned from raw bytes, or from a shape on a map
LEFT_OUT = (
    *("tinyblob", "blob", "mediumblob", "longblob", "binary", "varbinary", "vector", "geometry", "point"),
    *("linestring", "polygon", "multipoint", "multilinestring", "multipolygon", "geometrycollection", "geomcollection"),
)


def quoted(name: str) -> str:
    if "\0" in name:
        raise NoConnectionError("broken-off")
    return "`" + name.replace("`", "``") + "`"


def column(name: str, kind: str, whole_kind: str, in_key: int = 0, refers: bool = False) -> Column | None:
    """None for a kind that is left out."""
    q = quoted(name)
    text = f"cast({q} as char)"
    match kind:
        case "bit" if whole_kind == "bit(1)":
            return Column(name, f"case when {q} then 'Yes' when not {q} then 'No' end", "yes_no")
        case "bit":
            return Column(name, f"cast({q} + 0 as char)", "number", False, in_key, refers)
        case "date" | "datetime" | "timestamp":
            how = "%Y-%m-%d" if kind == "date" else "%Y-%m-%dT%H:%i:%s"
            # A day of nothing but zeros is how older tables say that there is none
            text = f"case when {q} <> 0 then date_format({q}, '{how}') end"
            return Column(name, text, "date", kind != "date", in_key if kind == "date" else 0, refers)
        case "float" | "double":
            # Without an exponent, which is no way to write an amount. A number too large for that is kept as it is, and
            # then counts as one that does not fit
            plain = f"cast(cast({q} as decimal(65, 20)) as char)"
            text = f"case when abs({q}) < 1e44 and {text} like '%e%' then {plain} else {text} end"
            return Column(name, text, "number", False, 0, refers)
        case "decimal":
            return Column(name, text, "number", False, in_key, refers)
        case "binary" if whole_kind == "binary(16)":
            # How most tools keep an ID of the long kind
            return Column(name, f"lower(hex({q}))", "id", False, in_key, refers)
        case "uuid":
            return Column(name, text, "id", False, in_key, refers)
        case _ if kind in WHOLE:
            if "zerofill" in whole_kind:
                text = f"cast({q} + 0 as char)"
            # One of a single figure is often a yes or a no, which the values show
            return Column(name, text, None if whole_kind.startswith("tinyint(1)") else "number", False, in_key, refers)
        case _ if kind in LEFT_OUT:
            return None
        case _:
            return Column(name, f"left({text}, {CELL + 1})", None, False, in_key, refers)


class _Trust:
    """What the driver calls once the server has agreed to TLS. The certificate is checked in the same way for all."""

    def __init__(self, begin: Callable[[], Careful]) -> None:
        self._begin = begin

    def wrap_socket(self, _: object, server_hostname: str) -> Careful:
        return self._begin()


def more_than_reading(grant: str) -> bool:
    """For a line of `show grants`. A role is granted without an `ON`, and what it may do has lines of its own."""
    # Names go first, because they can hold any word
    what, on, _ = NAME.sub("", grant).partition(" ON ")
    if grant.startswith("REVOKE "):
        # Something that was taken away again for one database
        return False
    return bool(on) and not {right.strip() for right in what.removeprefix("GRANT ").split(",")} <= READING


class MySql(Database):
    def __init__(self, given: DatabasePass, seconds: float) -> None:
        plain = through_guard(given)

        def begin() -> Careful:
            self._line = Careful(over_tls(plain, given), seconds)
            return self._line

        self._line = Careful(plain, GREETING)
        with self._named():
            self._db = connections.Connection(
                user=given.user,
                password=given.password.encode(),
                database=given.database,
                charset="utf8mb4",
                # Whatever it is, the driver then goes no further without TLS
                ssl=ssl.create_default_context(),
                sql_mode="",
                # Everything stays text
                conv=encoders,
                cursorclass=SSCursor,
                program_name="ChurnGrid",
                defer_connect=True,
            )
            self._db.ctx = _Trust(begin)
            try:
                self._db.connect(self._line)
            except RuntimeError:
                # The driver has no part for the way of signing in that this account uses
                raise NoConnectionError("sign-in-refused") from None
        self._maria = "mariadb" in self._db.server_version.lower()
        self._limit = "max_statement_time = {}" if self._maria else "max_execution_time = {}000"
        self.ask("set session transaction isolation level repeatable read")
        self.ask("set time_zone = '+00:00', lock_wait_timeout = 10, net_write_timeout = 600")
        # The server may cut every answer short, and say nothing about it
        self.ask(f"set sql_select_limit = 18446744073709551615, {self._limit.format(0)}")
        self.ask("start transaction with consistent snapshot, read only")

    def _close(self) -> None:
        self._db.close()

    def _problem(self, error: Exception) -> str | None:
        code = error.args[0] if isinstance(error, MySQLError) and error.args else None
        return PROBLEMS.get(code) if self._db._secure or code in IN_THE_CLEAR else None

    def ask(self, question: str) -> Sequence[Sequence[Any]]:
        self._line.left = LARGEST_ANSWER
        with self._named():
            self._db.query(question)
            return self._db._result.rows or ()

    def _found(self) -> list[Table]:
        found = {
            name: Table(name, quoted(name), int(rows), False, kind != "VIEW")
            for name, kind, rows in self.ask(WHICH_TABLES)
        }
        keys = {(table, name): int(place) for table, name, place in self.ask(WHICH_KEYS)}
        for (of, _), place in keys.items():
            # From here, because a column that may not be read can be missing from the list of columns
            if of in found:
                found[of].key_size = max(found[of].key_size, place)
        refer = {(table, name) for table, name in self.ask(WHICH_REFER)}
        for of, name, kind, whole_kind, privileges in self.ask(WHICH_COLUMNS):
            table = found.get(of)
            if table is None:
                continue
            if "select" not in privileges.lower().split(","):
                continue
            made = column(name, kind.lower(), whole_kind.lower(), keys.get((of, name), 0), (of, name) in refer)
            if made:
                table.columns.append(made)
        return list(found.values())

    def is_master(self) -> bool:
        # With the roles that are not in use, because whoever has the password can put them to use
        with self._named():
            grants = list(self.ask("show grants"))
            if self._maria:
                # One after another, because it lets no two be in use at once
                for (role,) in self.ask(MY_ROLES):
                    self.ask(f"set role {quoted(role)}")
                    grants += self.ask("show grants")
            else:
                try:
                    self.ask("set role all")
                except NoConnectionError:
                    # There are none before version 8. If the connection itself is gone, the next question fails as well
                    pass
                grants += self.ask("show grants")
            return any(more_than_reading(grant) for (grant,) in grants)

    def _stream(self, question: str, rows: Rows) -> None:
        self._line.left = LARGEST_ANSWER
        held: list[tuple[str | None, ...]] = []
        size = 0
        cursor = self._db.cursor()
        try:
            cursor.execute(question)
            if len(cursor.description or ()) != rows.width:
                raise NoConnectionError("broken-off")
            before = self._line.came
            for row in cursor:
                # All of them are counted, and each is small
                self._line.left = LARGEST_ANSWER
                rows.arrived(self._line.came - before)
                before = self._line.came
                held.append(row)
                size += len(row) + sum(len(value) for value in row if value)
                if size > AT_ONCE:
                    rows.add(held)
                    held, size = [], 0
            if self._db._result.has_next:
                raise NoConnectionError("broken-off")
        except BaseException:
            # The driver would otherwise read all that is left of the answer before it lets go
            if self._db._result:
                self._db._result.unbuffered_active = False
            raise
        finally:
            # And it would read on when Python lets go of the cursor, where nobody can catch what the server says
            cursor.connection = None
        rows.add(held)

    def _within[T](self, seconds: int, work: Callable[[], T]) -> T | None:
        self.ask(f"set session {self._limit.format(seconds)}")
        try:
            done = work()
        except NoConnectionError:
            # If the connection itself is gone, the next question fails as well and ends the look
            done = None
        self.ask(f"set session {self._limit.format(0)}")
        return done

    def _spread(self, table: Table) -> str | None:
        """A few rows from each of many places in a key of whole numbers. There is no quick way in without one."""
        if len(table.key) != 1 or table.key[0].holds != "number":
            return None
        key = quoted(table.key[0].name)
        # The addition is for bits, which would come as raw bytes
        ((low, high),) = self.ask(f"select min({key}) + 0, max({key}) + 0 from {table.quoted}")  # noqa: S608
        if low is None or not (low.lstrip("-") + high.lstrip("-")).isdigit():
            return None
        first, step = int(low), (int(high) - int(low)) // PLACES
        wide = max(1, SAMPLE * step // table.rows)
        places = (f"{key} between {first + i * step} and {first + i * step + wide}" for i in range(PLACES))
        return f" where {' or '.join(places)}{self._first(SAMPLE)}"

    def _first(self, rows: int) -> str:
        return f" limit {rows}"

    def _after(self, changed: Column, until: str) -> str:
        return f"{quoted(changed.name)} > timestamp '{until}' - interval 1 hour"

    def _state(self, table: Table, changed: Column, since: str) -> str:
        name = quoted(changed.name)
        return (
            # A day of nothing but zeros says no more than a blank does
            f"select count(*), sum({since}), sum(coalesce({name}, 0) = 0),"  # noqa: S608
            # A date far ahead, typed by mistake, must not hide every change until that day
            f" date_format(max(case when {name} <> 0 and {name} < now() + interval 1 day then {name} end),"
            " '%Y-%m-%d %H:%i:%s.%f')"
            f" from {table.quoted}"
        )
