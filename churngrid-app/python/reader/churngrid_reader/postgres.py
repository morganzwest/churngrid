"""PostgreSQL in its own words. Everything is asked inside one read-only transaction."""

import csv
import io
from collections.abc import Callable, Sequence
from typing import Any

from churngrid_contract.models import DatabasePass
from pg8000.core import CoreConnection
from pg8000.exceptions import DatabaseError

from .connector import AT_ONCE, LARGEST_TABLE, SAMPLE, Column, Database, Rows, Table
from .table import CELL
from .way_out import LARGEST_ANSWER, Careful, NoConnectionError, handshake, over_tls, through_guard

ASK_FOR_TLS = b"\x00\x00\x00\x08\x04\xd2\x16\x2f"
PROBLEMS = {
    "3D000": "no-such-database",
    "53300": "too-many-connections",
    "57P03": "no-answer",
    "42501": "sign-in-refused",
}
# The part of the server that stops a question which a policy on rows would have cut short. Its code is that of every
# other right that is missing, and its words come in many languages
STOPS_HIDING = "check_enable_rls"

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
       coalesce(b.typcategory, t.typcategory)::text,
       coalesce(array_position(k.conkey, a.attnum), 0)::text, coalesce(cardinality(k.conkey), 0)::text,
       exists (select 1 from pg_constraint f
                where f.conrelid = a.attrelid and f.contype = 'f' and a.attnum = any (f.conkey))::text
  from pg_attribute a join pg_type t on t.oid = a.atttypid
  left join pg_type b on b.oid = nullif(t.typbasetype, 0)
  left join pg_constraint k on k.conrelid = a.attrelid and k.contype = 'p'
 where a.attrelid = any ('{%s}'::oid[]) and a.attnum > 0 and not a.attisdropped
   and has_column_privilege(a.attrelid, a.attnum, 'SELECT') and coalesce(b.typname, t.typname) <> 'bytea'
 order by a.attrelid, a.attnum
"""
# Every table and view whose rows are held to policies for this sign-in, and whether those plainly let all of them
# through. Behind a view they are the policies for its owner, or for whoever asks if it is a `security_invoker`.
# Superusers, roles with BYPASSRLS, and owners unless the table forces them are held to none. One policy that is for
# everything is enough, as long as no restrictive one takes some away again
WHICH_HIDE = """
with recursive me (id) as (select oid from pg_roles where rolname = current_user),
behind (top, id, role) as (
  select c.oid, c.oid, me.id from me cross join pg_class c where c.oid = any ('{%s}'::oid[])
   union
  select b.top, d.refobjid,
         case when exists (select 1 from pg_options_to_table(v.reloptions) o
                            where case when o.option_name = 'security_invoker' then o.option_value::bool end)
              then me.id else v.relowner end
    from me cross join behind b join pg_class v on v.oid = b.id and v.relkind = 'v'
    join pg_rewrite w on w.ev_class = v.oid and w.ev_type = '1'
    join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = w.oid
                    and d.refclassid = 'pg_class'::regclass and d.refobjid <> v.oid
)
select b.top::int8::text, bool_and(p.lets_all)::text
  from behind b join pg_class t on t.oid = b.id and t.relrowsecurity join pg_roles r on r.oid = b.role
 cross join lateral (
   select coalesce(bool_or(p.every) filter (where p.polpermissive), false)
          and coalesce(bool_and(p.every) filter (where not p.polpermissive), true) as lets_all
     from (select polpermissive, pg_get_expr(polqual, polrelid) = 'true' as every from pg_policy
            where polrelid = t.oid and polcmd in ('r', '*')
              and exists (select 1 from unnest(polroles) g (id)
                           where case when g.id = 0 then true else pg_has_role(r.oid, g.id, 'USAGE') end)) p
 ) p
 where not r.rolsuper and not r.rolbypassrls
   and (t.relforcerowsecurity or not pg_has_role(r.oid, t.relowner, 'USAGE'))
 group by b.top
"""


def quoted(name: str) -> str:
    if "\0" in name:
        raise NoConnectionError("broken-off")
    return '"' + name.replace('"', '""') + '"'


def text_of(name: str, kind: str) -> str:
    name = quoted(name)
    match kind:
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


def column(name: str, kind: str, category: str, in_key: int, refers: bool) -> Column:
    holds = {"uuid": "id", "bool": "yes_no", "time": None, "timetz": None}.get(
        kind, {"D": "date", "N": "number"}.get(category)
    )
    moment = kind in ("timestamp", "timestamptz")
    whole = not moment and kind not in ("float4", "float8")
    return Column(name, text_of(name, kind), holds, moment, in_key if whole else 0, refers)


class _Csv:
    """Takes a copy as it comes over the line."""

    def __init__(self, rows: Rows) -> None:
        self._rows = rows
        self._held: list[bytes] = []
        self._size = 0

    def write(self, data: bytes) -> None:
        self._held.append(data)
        self._size += len(data)
        self._rows.arrived(len(data))
        if self._size > AT_ONCE:
            self.flush()

    def flush(self) -> None:
        # The server sends whole rows, so a batch ends where a row does
        text = b"".join(self._held).decode("utf-8", "replace")
        self._held, self._size = [], 0
        try:
            # A line with nothing on it is a row whose only column is blank
            rows = [row or [""] for row in csv.reader(io.StringIO(text, newline=""), strict=True)]
        except csv.Error:
            raise NoConnectionError("broken-off") from None
        self._rows.add(rows)


class Postgres(Database):
    def __init__(self, given: DatabasePass, seconds: float) -> None:
        plain = through_guard(given)
        with handshake(plain):
            # It is first asked in the clear whether there is TLS. Nothing else is ever sent without it
            plain.sendall(ASK_FOR_TLS)
            answer = plain.recv(1)
            if answer != b"S":
                # Anything but S and N is no PostgreSQL
                raise NoConnectionError("not-encrypted" if answer == b"N" else "broken-off")
        line = self._line = Careful(over_tls(plain, given), seconds)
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
            self.ask("set local statement_timeout = 0")
            # An error and not fewer rows, wherever a policy would hide some. `ready` takes it back for one table
            self.ask("set local row_security = off")

    def _close(self) -> None:
        self._db.close()

    def _problem(self, error: Exception) -> str | None:
        if not isinstance(error, DatabaseError):
            return None
        said = error.args[0] if error.args and isinstance(error.args[0], dict) else {}
        code = str(said.get("C", ""))
        if code == "42501" and said.get("R") == STOPS_HIDING:
            return "hidden-rows"
        return "sign-in-refused" if code.startswith("28") else PROBLEMS.get(code)

    def ask(self, question: str) -> Sequence[Sequence[Any]]:
        self._line.left = LARGEST_ANSWER
        with self._named():
            return self._db.execute_simple(question).rows or []

    def _found(self) -> list[Table]:
        by_id = {
            oid: Table(
                name if schema == "public" else f"{schema}.{name}",
                f"{quoted(schema)}.{quoted(name)}",
                int(rows),
                write == "true",
                kind in ("r", "p", "m"),
            )
            for oid, schema, name, kind, rows, write in self.ask(WHICH_TABLES)
        }
        if by_id:
            for oid, name, kind, category, in_key, size, refers in self.ask(WHICH_COLUMNS % ",".join(by_id)):
                by_id[oid].key_size = int(size)
                by_id[oid].columns.append(column(name, kind, category, int(in_key), refers == "true"))
            for oid, lets_all in self.ask(WHICH_HIDE % ",".join(by_id)):
                by_id[oid].held = True
                by_id[oid].sight = None if lets_all == "true" else "part"
        return list(by_id.values())

    def ready(self, table: Table) -> None:
        with self._named():
            self.ask(f"set local row_security = {'on' if table.held else 'off'}")

    def is_master(self) -> bool:
        return list(self.ask("select rolsuper::text from pg_roles where rolname = current_user")) == [["true"]]

    def _stream(self, question: str, rows: Rows) -> None:
        into = _Csv(rows)
        # The rows themselves are counted, and every message with them is small
        self._line.left = 4 * LARGEST_TABLE
        self._db.execute_unnamed(f"copy ({question}) to stdout with (format csv, encoding 'UTF8')", stream=into)
        into.flush()

    def _within[T](self, seconds: int, work: Callable[[], T]) -> T | None:
        self.ask("savepoint tried")
        self.ask(f"set local statement_timeout = '{seconds}s'")
        try:
            done = work()
        except NoConnectionError as error:
            # If the connection itself is gone, this fails as well and ends the look
            self.ask("rollback to savepoint tried")
            if error.problem == "hidden-rows":
                raise
            return None
        self.ask("set local statement_timeout = 0")
        return done

    def _spread(self, table: Table) -> str:
        # Four times as much, because only whole pages are chosen, and some have few rows
        share = min(100.0, 400.0 * SAMPLE / table.rows)
        return f" tablesample system ({share:.6f}){self._first(SAMPLE)}"

    def _first(self, rows: int) -> str:
        return f" limit {rows}"

    def _after(self, changed: Column, until: str) -> str:
        return f"{quoted(changed.name)} > timestamp '{until}' - interval '1 hour'"

    def _state(self, table: Table, changed: Column, since: str) -> str:
        name = quoted(changed.name)
        return (
            f"select count(*)::text, (count(*) filter (where {since}))::text,"  # noqa: S608
            f" (count(*) filter (where {name} is null))::text,"
            # A date far ahead, typed by mistake, must not hide every change until that day
            f" to_char(max({name}) filter (where {name} < now() + interval '1 day'), 'YYYY-MM-DD HH24:MI:SS.US')"
            f" from {table.quoted}"
        )
