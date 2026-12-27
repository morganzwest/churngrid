"""PostgreSQL, read and never written: which tables there are, a sample of each, and a copy of one.

Everything is asked inside one read-only transaction that sees the database as it was at one moment. No question holds
anything a person typed. Names come out of the database's own catalogue and go back in quotation marks (FR-36).
"""

import csv
import io
import re
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

import pyarrow as pa
from churngrid_contract.models import DatabasePass
from pg8000.core import CoreConnection
from pg8000.exceptions import DatabaseError

from .profile import Profile
from .refusal import RefusedError
from .table import CELL, COLUMNS, Notes, column_of, names
from .way_out import LARGEST_ANSWER, Careful, NoConnectionError, over_tls, through_guard

TABLES = 200
SAMPLE = 2_000
# Below this the first rows are as good as any. Above it they are often the oldest, and say little about the rest
SPREAD_FROM = 20_000
LOOKING = 90
AT_ONCE = 4 * 1024 * 1024
# As text. About two hundred million rows of ten short columns
LARGEST_TABLE = 20 * 1024**3
CHANGED = re.compile(
    r"^(row_?)?(last_?)?(updated|modified|changed|edited)(_?(at|on|date|time|ts|timestamp|datetime|utc))*$"
    r"|^(date|time)_?(updated|modified|changed)$|^(last_?)?(update|modify|modification|change)_?(at|on|date|time|ts)$"
    r"|^system_?mod_?stamp$",
    re.IGNORECASE,
)
MOMENT = re.compile(r"\d{4,6}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?")
PROBLEMS = {
    "3D000": "no-such-database",
    "53300": "too-many-connections",
    "57P03": "no-answer",
    "42501": "sign-in-refused",
}

# Whatever belongs to an extension, such as the shapes of the world's maps, is not somebody's data
WHICH_TABLES = """
select c.oid::int8::text, n.nspname::text, c.relname::text, c.relkind::text, greatest(c.reltuples, 0)::int8::text,
       (has_table_privilege(c.oid, 'INSERT') or has_table_privilege(c.oid, 'UPDATE')
         or has_table_privilege(c.oid, 'DELETE') or has_table_privilege(c.oid, 'TRUNCATE'))::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition
   and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
   and has_schema_privilege(n.oid, 'USAGE') and has_any_column_privilege(c.oid, 'SELECT')
   and not exists (select 1 from pg_depend d
                    where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
 order by n.nspname <> 'public', n.nspname, c.relname
"""
# Raw bytes are left out here, because no rule could be learned from them
WHICH_COLUMNS = """
select a.attrelid::int8::text, a.attname::text, coalesce(b.typname, t.typname)::text,
       coalesce(b.typcategory, t.typcategory)::text, (a.attnotnull)::text,
       coalesce(array_position(k.conkey, a.attnum), 0)::text,
       exists (select 1 from pg_constraint f
                where f.conrelid = a.attrelid and f.contype = 'f' and a.attnum = any (f.conkey))::text
  from pg_attribute a join pg_type t on t.oid = a.atttypid
  left join pg_type b on b.oid = nullif(t.typbasetype, 0)
  left join pg_constraint k on k.conrelid = a.attrelid and k.contype = 'p'
 where a.attrelid = any ('{%s}'::oid[]) and a.attnum > 0 and not a.attisdropped
   and has_column_privilege(a.attrelid, a.attnum, 'SELECT') and coalesce(b.typname, t.typname) <> 'bytea'
 order by a.attrelid, a.attnum
"""


@dataclass
class Column:
    name: str
    kind: str
    category: str
    not_null: bool
    # Its place in the primary key, from 1. Zero when it is not in it
    in_key: int
    refers: bool
    # As it is called everywhere else in ChurnGrid
    shown: str = ""

    @property
    def text(self) -> str:
        """The value as text that every kind of source shares. Never more of it than is kept."""
        name = quoted(self.name)
        match self.kind:
            case "bool":
                return f"case {name} when true then 'Yes' when false then 'No' end"
            case "timestamp" | "timestamptz":
                return f"to_char({name}, 'YYYY-MM-DD\"T\"HH24:MI:SS')"
            case "float4" | "float8":
                return f"case when abs({name}) < 'Infinity' then {name}::numeric::text end"
            case "inet":
                return f"abbrev({name})"
            case "money":
                return f"{name}::numeric::text"
            case "date" | "int2" | "int4" | "int8" | "numeric" | "uuid":
                return f"{name}::text"
            case _:
                return f"left({name}::text, {CELL + 1})"


@dataclass
class Table:
    oid: int
    schema: str
    name: str
    kind: str
    rows: int
    can_write: bool
    shown: str = ""
    columns: list[Column] = field(default_factory=list)

    @property
    def quoted(self) -> str:
        return f"{quoted(self.schema)}.{quoted(self.name)}"

    @property
    def key(self) -> list[Column]:
        return sorted((c for c in self.columns if c.in_key), key=lambda c: c.in_key)

    @property
    def changed(self) -> Column | None:
        """The column that says when a row was last changed, if one does so for every row."""
        moments = (c for c in self.columns if c.kind in ("timestamp", "timestamptz") and CHANGED.match(c.name))
        return next(moments, None)


def quoted(name: str) -> str:
    if "\0" in name:
        raise NoConnectionError("broken-off")
    return '"' + name.replace('"', '""') + '"'


class _OursError(Exception):
    """Our own code failed while rows were coming in. The database had nothing to do with it."""


class _Rows:
    """Takes a copy as it comes over the line, and gives it on a batch at a time."""

    def __init__(self, columns: Sequence[str], give: Callable[[pa.RecordBatch], None], notes: Notes) -> None:
        self._columns = list(columns)
        self._give = give
        self._notes = notes
        self._held: list[bytes] = []
        self._size = self._all = 0

    def write(self, data: bytes) -> None:
        self._held.append(data)
        self._size += len(data)
        self._all += len(data)
        if self._all > LARGEST_TABLE:
            raise _OursError from RefusedError(
                "This table is too large", f"ChurnGrid copies up to {LARGEST_TABLE // 1024**3} GB of one table."
            )
        if self._size > AT_ONCE:
            self.flush()

    def flush(self) -> None:
        # The server sends whole rows, so a batch ends where a row does
        text = b"".join(self._held).decode("utf-8", "replace")
        self._held, self._size = [], 0
        width = len(self._columns)
        try:
            # A line with nothing on it is a row whose only column is blank
            rows = [row or [""] for row in csv.reader(io.StringIO(text, newline=""), strict=True)]
        except csv.Error:
            raise NoConnectionError("broken-off") from None
        if any(len(row) != width for row in rows):
            raise NoConnectionError("broken-off")
        if rows:
            self._notes.rows += len(rows)
            columns = [column_of(values, self._notes) for values in zip(*rows, strict=True)]
            try:
                self._give(pa.record_batch(columns, names=self._columns))
            except Exception as error:
                raise _OursError from error


class Postgres:
    def __init__(self, given: DatabasePass, seconds: float) -> None:
        line = self._line = Careful(over_tls(through_guard(given), given), seconds)
        with self._named():
            self._db = CoreConnection(
                given.user,
                host=None,
                database=given.database,
                password=given.password,
                # Already encrypted, and to a server whose certificate was checked
                ssl_context=False,
                sock=line,
                application_name="ChurnGrid",
            )
            self.ask("begin isolation level repeatable read read only")
            # Nothing somebody made in the database may stand in for a function that is asked for by its short name
            self.ask("set local search_path = pg_catalog")
            self.ask("set local datestyle = 'ISO, YMD'")
            self.ask("set local timezone = 'UTC'")
            self.ask("set local lock_timeout = '10s'")

    def __enter__(self) -> "Postgres":
        return self

    def __exit__(self, *_: object) -> None:
        try:
            self._db.close()
        except Exception:  # noqa: S110
            # It may have gone already, and nothing is lost with it
            pass

    @contextmanager
    def _named(self) -> Iterator[None]:
        """Whatever goes wrong gets one of our names. What the server said about it goes no further."""
        try:
            yield
        except (NoConnectionError, MemoryError):
            raise
        except _OursError as error:
            raise error.__cause__ or error from None
        except DatabaseError as error:
            said = error.args[0] if error.args and isinstance(error.args[0], dict) else {}
            code = str(said.get("C", ""))
            raise NoConnectionError(
                "sign-in-refused" if code.startswith("28") else PROBLEMS.get(code, "broken-off")
            ) from None
        except TimeoutError:
            raise NoConnectionError("no-answer") from None
        except Exception:
            # A server that does not keep to the rules can make the driver fall over in any way at all
            raise NoConnectionError("broken-off") from None

    def ask(self, question: str) -> list[list[Any]]:
        self._line.left = LARGEST_ANSWER
        with self._named():
            return self._db.execute_simple(question).rows or []

    def tables(self) -> list[Table]:
        found = [
            Table(int(oid), schema, name, kind, int(rows), write == "true")
            for oid, schema, name, kind, rows, write in self.ask(WHICH_TABLES)
        ]
        by_id = {t.oid: t for t in found}
        if by_id:
            for oid, name, kind, category, not_null, in_key, refers in self.ask(
                WHICH_COLUMNS % ",".join(str(i) for i in by_id)
            ):
                by_id[int(oid)].columns.append(
                    Column(name, kind, category, not_null == "true", int(in_key), refers == "true")
                )
        out, taken = [], set()
        for table in found:
            plain = table.name if table.schema == "public" else f"{table.schema}.{table.name}"
            table.shown = "".join(c if c.isprintable() else " " for c in plain)[:200].strip()
            # Two that look the same cannot be told apart later, so only the first is offered
            if table.columns and table.shown and table.shown not in taken:
                taken.add(table.shown)
                for column, shown in zip(table.columns, names(c.name for c in table.columns), strict=True):
                    column.shown = shown
                out.append(table)
        return out

    def is_master(self) -> bool:
        rows = self.ask("select rolsuper::text from pg_roles where rolname = current_user")
        return rows == [["true"]]

    def _copy(
        self, table: Table, columns: Sequence[Column], give: Callable[[pa.RecordBatch], None], notes: Notes, rest: str
    ) -> None:
        rows = _Rows([c.shown for c in columns], give, notes)
        what = ", ".join(c.text for c in columns)
        # The rows themselves are counted, and every message with them is small
        self._line.left = 4 * LARGEST_TABLE
        with self._named():
            self._db.execute_unnamed(
                f"copy (select {what} from {table.quoted}{rest}) to stdout with (format csv, encoding 'UTF8')",  # noqa: S608
                stream=rows,
            )
            rows.flush()

    def sample(self, table: Table, columns: Sequence[Column] | None = None, seconds: int = 10) -> Profile | None:
        """Some rows from all over a large table. None when they cannot be read, or not in time."""
        columns = columns or table.columns
        spread = table.rows > SPREAD_FROM and table.kind in ("r", "p", "m")
        share = min(100.0, 400.0 * SAMPLE / max(1, table.rows))
        # Few pages may be chosen, or none, and then the first rows have to do
        for rest in ([f" tablesample system ({share:.6f})"] if spread else []) + [""]:
            profile = Profile()
            self.ask("savepoint sample")
            self.ask(f"set local statement_timeout = '{seconds}s'")
            try:
                self._copy(table, columns, profile.add, Notes(), f"{rest} limit {SAMPLE}")
            except NoConnectionError:
                # If the connection itself is gone, this fails as well and ends the look
                self.ask("rollback to savepoint sample")
                return None
            self.ask("set local statement_timeout = 0")
            if not rest or profile.rows >= SAMPLE // 4:
                break
        if not profile.rows:
            profile.add(pa.record_batch([pa.array([], pa.string()) for _ in columns], names=[c.shown for c in columns]))
        return profile

    def count(self, table: Table, seconds: int = 10) -> int | None:
        """How many rows there are, for a table whose own estimate is missing. None when that takes too long."""
        self.ask("savepoint counted")
        self.ask(f"set local statement_timeout = '{seconds}s'")
        try:
            ((rows,),) = self.ask(f"select count(*)::text from {table.quoted}")  # noqa: S608
        except NoConnectionError:
            self.ask("rollback to savepoint counted")
            return None
        self.ask("set local statement_timeout = 0")
        return int(rows)

    def whole(
        self, table: Table, columns: Sequence[Column], give: Callable[[pa.RecordBatch], None], notes: Notes
    ) -> None:
        self._copy(table, columns, give, notes, "")

    def state(self, table: Table, changed: Column, until: str | None) -> tuple[int, int, int, str | None]:
        """How many rows there are, how many changed since `until`, how many never say when, and the latest moment."""
        name = quoted(changed.name)
        since = f"count(*) filter (where {name} > {_moment(until)})" if until else "count(*)"
        ((rows, new, silent, last),) = self.ask(
            f"select count(*)::text, ({since})::text, count(*) filter (where {name} is null)::text,"  # noqa: S608
            # A date far ahead, typed by mistake, must not hide every change until that day
            f" to_char(max({name}) filter (where {name} < now() + interval '1 day'), 'YYYY-MM-DD HH24:MI:SS.US')"
            f" from {table.quoted}"
        )
        return int(rows), int(new), int(silent), last if last and MOMENT.fullmatch(last) else None

    def since(
        self,
        table: Table,
        columns: Sequence[Column],
        changed: Column,
        until: str,
        give: Callable[[pa.RecordBatch], None],
        notes: Notes,
    ) -> None:
        self._copy(table, columns, give, notes, f" where {quoted(changed.name)} > {_moment(until)}")


def _moment(until: str) -> str:
    """A little earlier than the last one seen. A change that took a while may carry a time from before it was there."""
    if not MOMENT.fullmatch(until):
        raise NoConnectionError("broken-off")
    return f"timestamp '{until}' - interval '1 hour'"


def settle(column: Column, found: dict[str, Any]) -> dict[str, Any]:
    """What the database itself says a column is, where that is more certain than what a sample looks like."""
    kind, category = found["type"], column.category
    right: str | None = None
    if column.in_key or column.refers or column.kind == "uuid":
        right = "id"
    elif column.kind == "bool":
        right = "yes_no"
    elif category == "D":
        right = "date" if column.kind != "time" and column.kind != "timetz" else None
    elif category == "N" and (kind not in ("number", "id", "yes_no", "date") or found["writing"].get("serial")):
        right = "number"
    elif kind == "empty":
        right = "text"
    if right is None or right == kind:
        return found
    return {
        **found,
        "type": right,
        "writing": {},
        "assumed": False,
        "misfits": 0,
        "misfit_examples": [],
        "low": None,
        "high": None,
    }


def look(db: Postgres, report: Callable[[int], None]) -> dict[str, Any]:
    """Every table that can be read, with a sample of each, as the preview shows them (FR-43)."""
    started = time.monotonic()
    every = db.tables()
    if not every:
        raise NoConnectionError("nothing-readable")
    tables: list[dict[str, Any]] = []
    left_out: list[dict[str, str]] = []
    for done, table in enumerate(every):
        if len(tables) >= TABLES or time.monotonic() - started > LOOKING:
            more = len(every) - done
            left_out.append(
                {"name": table.shown, "why": f"There are {more:,} more tables than ChurnGrid looks at in one go."}
            )
            break
        if len(table.columns) > COLUMNS:
            why = f"It has {len(table.columns):,} columns, and the limit is {COLUMNS}."
            left_out.append({"name": table.shown, "why": why})
        elif (profile := db.sample(table)) is None:
            left_out.append({"name": table.shown, "why": "It could not be read, or not within ten seconds."})
        else:
            result = profile.result()
            rows, sure = table.rows, profile.rows < SAMPLE
            if sure:
                rows = profile.rows
            elif rows < 2 * SAMPLE and (counted := db.count(table)) is not None:
                # Its estimate is old or was never made, and a view has none
                rows, sure = counted, True
            tables.append(
                {
                    "name": table.shown,
                    **result,
                    "rows": max(rows, profile.rows),
                    **({} if sure else {"about": True}),
                    "columns": [settle(c, f) for c, f in zip(table.columns, result["columns"], strict=True)],
                    "heading_row": None,
                    "skipped": 0,
                    "skipped_rows": [],
                    "shortened": 0,
                }
            )
        report(100 * (done + 1) // len(every))
    if not tables:
        raise NoConnectionError("nothing-readable")
    return {
        "kind": "postgres",
        "separator": None,
        "encoding": None,
        "unread": 0,
        "tables": tables,
        "left_out": left_out[:200],
        "can_write": db.is_master() or any(t.can_write for t in every),
    }
