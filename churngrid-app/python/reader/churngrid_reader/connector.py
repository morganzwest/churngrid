"""What databases of every kind have in common: what a table is, how much of it is read, and what is found in it.
HubSpot is one of them as far as its tables go, but it takes no questions in SQL.

The connector of one kind signs in, and puts each question in the words of that kind. No question holds anything that a
person typed. Names come out of the database's own catalogue and go back in quotation marks (FR-36). Everything is asked
of the database as it was at one moment, and nothing is ever written.
"""

import re
import time
from abc import ABC, abstractmethod
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Literal, Self

import pyarrow as pa

from .copying import LARGEST_TABLE, too_large
from .profile import Profile
from .table import COLUMNS, Notes, column_of, names, printable
from .way_out import Careful, NoConnectionError

TABLES = 200
SAMPLE = 2_000
# Below this the first rows are as good as any. Above it they are often the oldest, and say little about the rest
SPREAD_FROM = 20_000
LOOKING = 90
AT_ONCE = 4 * 1024 * 1024
CHANGED = re.compile(
    r"^(row_?)?(last_?)?(updated|modified|changed|edited)(_?(at|on|date|time|ts|timestamp|datetime|utc))*$"
    r"|^(date|time)_?(updated|modified|changed)$|^(last_?)?(update|modify|modification|change)_?(at|on|date|time|ts)$"
    r"|^system_?mod_?stamp$",
    re.IGNORECASE,
)
MOMENT = re.compile(r"\d{4,6}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,7})?")

type Give = Callable[[pa.RecordBatch], None]


@dataclass
class Column:
    name: str
    # Its value as text that every kind of source shares, in the words of the database. Never more of it than is kept
    text: str
    # What the database itself says is in it, where that is certain
    holds: Literal["id", "yes_no", "date", "number", "category"] | None = None
    # Whether it is a day with a time
    moment: bool = False
    # Its place in the primary key, from 1. Zero when it is not in it, or when its text says less than its value, as for
    # a moment without its parts of a second. Two rows could then seem to be the same one
    in_key: int = 0
    refers: bool = False
    # For one that is there whether or not anybody uses it. It is only offered when something is in it
    spare: bool = False
    # As it is called everywhere else in ChurnGrid
    shown: str = ""


@dataclass
class Table:
    name: str
    quoted: str
    rows: int
    can_write: bool
    # For a table with real rows and not a question somebody saved
    solid: bool = True
    # How many columns its key has, with those that are left out or may not be read
    key_size: int = 0
    shown: str = ""
    columns: list[Column] = field(default_factory=list)
    # Why this sign-in may not be given every row, in the words of the contract. None when it is
    sight: Literal["part", "filtered", "unknown"] | None = None
    # Whether rules of PostgreSQL on its rows apply at all, also when they let all of them through
    held: bool = False

    @property
    def key(self) -> list[Column]:
        """Nothing when only a part of it is known, because rows that are not the same can agree in that."""
        found = sorted((c for c in self.columns if c.in_key), key=lambda c: c.in_key)
        return found if len(found) == self.key_size else []

    @property
    def changed(self) -> Column | None:
        """The column that says when a row was last changed, if one does so for every row."""
        return next((c for c in self.columns if c.moment and CHANGED.match(c.name)), None)


class OursError(Exception):
    """Our own code failed while rows were coming in. The database had nothing to do with it."""


class Rows:
    """Takes rows as they come over the line, and gives them on a batch at a time."""

    def __init__(self, columns: Sequence[str], give: Give, notes: Notes) -> None:
        self._columns = list(columns)
        self._give = give
        self._notes = notes
        self._size = 0

    @property
    def width(self) -> int:
        return len(self._columns)

    def arrived(self, size: int) -> None:
        self._size += size
        if self._size > LARGEST_TABLE:
            raise OursError from too_large()

    def add(self, rows: Sequence[Sequence[str | None]]) -> None:
        if any(len(row) != self.width for row in rows):
            raise NoConnectionError("broken-off")
        if rows:
            self._notes.rows += len(rows)
            columns = [column_of(values, self._notes) for values in zip(*rows, strict=True)]
            try:
                self._give(pa.record_batch(columns, names=self._columns))
            except Exception as error:
                raise OursError from error


class Connector(ABC):
    """One connection, closed at the end of its `with`."""

    # What it means when no table at all could be read
    nothing = "nothing-readable"

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        try:
            self._close()
        except Exception:  # noqa: S110
            # It may have gone already, and nothing is lost with it
            pass

    @abstractmethod
    def _close(self) -> None: ...
    @abstractmethod
    def _problem(self, error: Exception) -> str | None:
        """Which of our names what the driver raised has. None when it says nothing about the sign-in."""

    @abstractmethod
    def _found(self) -> list[Table]:
        """Every table that this sign-in can read, without those of the database itself."""

    def ready(self, table: Table) -> None:  # noqa: B027
        """Said before its rows are read, by whoever has made sure that it is no secret when some of them are hidden."""

    @abstractmethod
    def is_master(self) -> bool:
        """Whether the sign-in may change something, although no single table says so. Asked last of all."""

    @abstractmethod
    def sample(
        self, table: Table, columns: Sequence[Column] | None = None, seconds: int = 10
    ) -> tuple[Profile, bool] | None:
        """Some rows from all over a large table, and whether that is every row it has.

        None when they cannot be read, or not in time.
        """

    @abstractmethod
    def count(self, table: Table, seconds: int = 10) -> int | None:
        """How many rows there are, for a table whose own estimate is missing. None when that takes too long."""

    @abstractmethod
    def whole(self, table: Table, columns: Sequence[Column], give: Give, notes: Notes) -> None:
        """Every row."""

    @abstractmethod
    def since(
        self, table: Table, columns: Sequence[Column], changed: Column, until: str, give: Give, notes: Notes
    ) -> None:
        """The rows that changed since then, or a while before."""

    @abstractmethod
    def state(self, table: Table, changed: Column, until: str | None) -> tuple[int, int, int, str | None]:
        """How many rows there are, how many changed since `until`, how many never say when, and the latest moment."""

    @contextmanager
    def _named(self) -> Iterator[None]:
        """Whatever goes wrong gets one of our names. What the server said about it goes no further."""
        try:
            yield
        except (NoConnectionError, MemoryError):
            raise
        except OursError as error:
            raise error.__cause__ or error from None
        except TimeoutError:
            raise NoConnectionError("no-answer") from None
        except Exception as error:
            # A server that does not keep to the rules can make the driver fall over in any way at all
            raise NoConnectionError(self._problem(error) or "broken-off") from None

    def tables(self) -> list[Table]:
        out, taken = [], set()
        with self._named():
            found = self._found()
        for table in found:
            table.shown = printable(table.name)
            # Two that look the same cannot be told apart later, so only the first is offered
            if table.columns and table.shown and table.shown not in taken:
                taken.add(table.shown)
                for column, shown in zip(table.columns, names(c.name for c in table.columns), strict=True):
                    column.shown = shown
                out.append(table)
        return out


class Database(Connector):
    """One that is asked in SQL. `sign_in` is the first thing it does."""

    _line: Careful

    # ---- What each kind says in its own words

    @abstractmethod
    def ask(self, question: str) -> Sequence[Sequence[Any]]: ...
    @abstractmethod
    def _stream(self, question: str, rows: Rows) -> None: ...
    @abstractmethod
    def _within[T](self, seconds: int, work: Callable[[], T]) -> T | None:
        """None when it failed or took too long, and the connection is still good."""

    @abstractmethod
    def _spread(self, table: Table) -> str | None:
        """What goes behind a table's name to read about `SAMPLE` rows from all over it. None where nothing does."""

    @abstractmethod
    def _first(self, rows: int) -> str:
        """The same for the first rows."""

    @abstractmethod
    def _after(self, changed: Column, until: str) -> str:
        """The condition for a row that changed since then, or an hour before.

        A change that took a while may carry a time from before it was there.
        """

    @abstractmethod
    def _state(self, table: Table, changed: Column, since: str) -> str:
        """The question behind `state`. `since` is a condition."""

    # ---- What is the same for all

    def _copy(self, table: Table, columns: Sequence[Column], give: Give, notes: Notes, rest: str) -> None:
        what = ", ".join(c.text for c in columns)
        with self._named():
            self._stream(f"select {what} from {table.quoted}{rest}", Rows([c.shown for c in columns], give, notes))  # noqa: S608

    def sample(
        self, table: Table, columns: Sequence[Column] | None = None, seconds: int = 10
    ) -> tuple[Profile, bool] | None:
        columns = columns or table.columns
        with self._named():
            spread = self._spread(table) if table.solid and table.rows > SPREAD_FROM else None
        every = False
        # Few may be found that way, or none, and then the first rows have to do
        for rest in [spread, self._first(SAMPLE)] if spread else [self._first(SAMPLE)]:
            profile = Profile()

            def read(rest: str = rest, profile: Profile = profile) -> bool:
                self._copy(table, columns, profile.add, Notes(), rest)
                return True

            if not self._within(seconds, read):
                return None
            if profile.rows >= SAMPLE // 4 and rest == spread:
                break
            every = rest != spread and profile.rows < SAMPLE
        if not profile.rows:
            profile.add(pa.record_batch([pa.array([], pa.string()) for _ in columns], names=[c.shown for c in columns]))
        return profile, every

    def count(self, table: Table, seconds: int = 10) -> int | None:
        def count() -> int:
            with self._named():
                return int(self.ask(f"select count(*) from {table.quoted}")[0][0])  # noqa: S608

        return self._within(seconds, count)

    def whole(self, table: Table, columns: Sequence[Column], give: Give, notes: Notes) -> None:
        self._copy(table, columns, give, notes, "")

    def since(
        self, table: Table, columns: Sequence[Column], changed: Column, until: str, give: Give, notes: Notes
    ) -> None:
        self._copy(table, columns, give, notes, f" where {self._after(changed, _moment(until))}")

    def state(self, table: Table, changed: Column, until: str | None) -> tuple[int, int, int, str | None]:
        since = self._after(changed, _moment(until)) if until else "1 = 1"
        with self._named():
            ((rows, new, silent, last),) = self.ask(self._state(table, changed, since))
            return int(rows), int(new or 0), int(silent or 0), last if last and MOMENT.fullmatch(last) else None


def _moment(until: str) -> str:
    if not MOMENT.fullmatch(until):
        raise NoConnectionError("broken-off")
    return until


def settle(column: Column, found: dict[str, Any]) -> dict[str, Any]:
    """What the database itself says a column is, where that is more certain than what a sample looks like."""
    kind = found["type"]
    right = "id" if column.in_key or column.refers else column.holds
    if right == "number" and kind in ("id", "yes_no", "date") and not found["writing"].get("serial"):
        return found
    if right in (None, "category") and kind == "empty":
        right = "text"
    # Only the names of choices can look like something that they are not
    if right == "category" and kind not in ("number", "id", "date"):
        return found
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


def worth(columns: Sequence[Column], found: Sequence[dict[str, Any]], room: int = COLUMNS) -> list[int]:
    """Which of these to offer: every one that is not spare, and as many of the others as there is room for."""
    order = {i: found[i]["blank"] for i, c in enumerate(columns) if c.spare and found[i]["type"] != "empty"}
    own = [i for i, c in enumerate(columns) if not c.spare]
    return sorted(own + sorted(order, key=lambda i: order[i])[: max(0, room - len(own))])


def _sample(db: Connector, table: Table) -> tuple[Profile, bool] | str:
    """Or why there is none."""
    db.ready(table)
    try:
        return db.sample(table) or "It could not be read, or not within ten seconds."
    except NoConnectionError as error:
        if error.problem != "hidden-rows":
            raise
        # It is hidden by a function in a view, and nobody could say what the view would then be a part of
        return "It uses a function that reads a table with row-level security, and this sign-in may not see all of it."


def look(db: Connector, kind: str, report: Callable[[int], None]) -> dict[str, Any]:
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
        if (columns := sum(not c.spare for c in table.columns)) > COLUMNS:
            why = f"It has {columns:,} columns, and the limit is {COLUMNS}."
            left_out.append({"name": table.shown, "why": why})
        elif isinstance(sample := _sample(db, table), str):
            left_out.append({"name": table.shown, "why": sample})
        else:
            profile, sure = sample
            result, rows = profile.result(), table.rows
            if sure:
                rows = profile.rows
            elif rows < 2 * SAMPLE and (counted := db.count(table)) is not None:
                # Its estimate is old or was never made, and a view has none
                rows, sure = counted, True
            these = worth(table.columns, result["columns"])
            tables.append(
                {
                    "name": table.shown,
                    **result,
                    "first_rows": [[row[i] for i in these] for row in result["first_rows"]],
                    "rows": max(rows, profile.rows),
                    **({} if sure else {"about": True}),
                    **({"sight": table.sight} if table.sight else {}),
                    "columns": [settle(table.columns[i], result["columns"][i]) for i in these],
                    "heading_row": None,
                    "skipped": 0,
                    "skipped_rows": [],
                    "shortened": 0,
                }
            )
        report(100 * (done + 1) // len(every))
    if not tables:
        raise NoConnectionError(db.nothing)
    return {
        "kind": kind,
        "separator": None,
        "encoding": None,
        "unread": 0,
        "tables": tables,
        "left_out": left_out[:200],
        "can_write": db.is_master() or any(t.can_write for t in every),
    }
