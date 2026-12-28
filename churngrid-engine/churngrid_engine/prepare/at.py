"""What was known about some records on some days. Steps work facts out from this and from nothing else."""

from functools import cached_property

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from . import windows
from .records import ALWAYS, Joined, Ready, Register, as_numbers
from .steps import STEPS, Step
from .tables import called
from .windows import Days, Places


class At:
    """`now` is for days that a copy was made on, such as today: the copy made that morning is known then. As
    of any other day only what was copied before it is."""

    def __init__(self, ready: Ready, record: np.ndarray, day: Days, now: bool = False) -> None:
        self._ready = ready
        self.asked = ready.asked
        self.record = record
        self.day = day
        self._copied = day + 1 if now else day

    @cached_property
    def _row(self) -> np.ndarray:
        """The newest copy made before each day that holds the record, or else the first one that does."""
        main = self._ready.main
        last = np.searchsorted(main.keys, windows.key(self.record, self._copied)) - 1
        return np.maximum(last, main.first[self.record])

    def fact(self, fact: Fact, step: Step | None) -> np.ndarray | pl.Series:
        if step is None:
            return self.own(called(self.asked.kind(self.asked.map.main, fact.column), fact.column))
        return STEPS[step.kind].work_one(step, fact, self)

    def number(self, column: str) -> np.ndarray:
        """A column of the main table. Unknown is NaN."""
        return as_numbers(self.own(called("number", column)))

    @cached_property
    def start(self) -> np.ndarray:
        """The day the record began, counted from 1970."""
        return as_numbers(self.own(called("day", self.asked.map.start)))

    def own(self, name: str) -> pl.Series:
        """A column of the main table, by its name in the frame."""
        return self._ready.main.rows[name].gather(self._row)

    def company(self, column: str) -> tuple[np.ndarray, Register]:
        """The register, and the place in it of each record. Which company a record is has nothing to do with
        the day, so the newest copy that holds the record says it."""
        main, register = self._ready.main, self._ready.register
        newest = np.searchsorted(main.keys, windows.first_of(np.arange(len(main.records)) + 1)) - 1
        return register.places(main.rows[called("text", column)].gather(newest))[self.record], register

    def joined(self, table: str) -> Joined:
        return self._ready.joined[table]

    def says(self, table: str) -> tuple[Days, Days]:
        """The first day that the table can speak for, and the day it is read as of: the reference date, or
        the last day it has. "None since then" would be a guess, and a wrong one for everybody at once."""
        span = self.joined(table).span
        assert span is not None  # noqa: S101
        return span.at(self.day)

    def until(self, table: str) -> Days:
        return self.says(table)[1]

    def before(self, table: str, days: int, skip: int = 0) -> Places:
        """Rows dated in the `days` before each reference date, or before the day `skip` days earlier. Never
        on it."""
        end = self.until(table) - skip
        return windows.between(self.joined(table).keys, self.record, end - days, end)

    def count(self, table: str, days: int, skip: int = 0) -> np.ndarray:
        """Not matched is not the same as none (FR-118), and neither is a time before the table began."""
        first, end = self.before(table, days, skip)
        joined = self.joined(table)
        begins, until = self.says(table)
        # Without an ID a record is matched once a row turns up, such as under its name. That one does later
        # must not show, because it says that the record is still there by then
        rows = windows.between(joined.keys, self.record, np.full(len(until), -ALWAYS), until)
        there = joined.known[self.record] | (rows[1] > rows[0])
        there &= until - skip - days >= begins
        return np.where(there, (end - first).astype(np.float64), np.nan)

    def looked_up(self, table: str, name: str) -> pl.Series:
        """A column of a table without dates, as the newest copy made before each day had it."""
        place, there = self._detail(table)
        rows = self.joined(table).rows
        return rows[name].gather(pl.Series(np.where(there, place, 0)).set(pl.Series(~there), None))

    def covered(self, table: str) -> np.ndarray:
        """Whether the table without dates has a row for the record, in the copy used for that day."""
        return self._detail(table)[1]

    def _detail(self, table: str) -> tuple[np.ndarray, np.ndarray]:
        joined = self.joined(table)
        assert joined.taken is not None  # noqa: S101
        copy = np.maximum(np.searchsorted(joined.taken, self._copied) - 1, 0)
        wanted = copy * len(self._ready.main.records) + self.record
        place = np.searchsorted(joined.keys, wanted)
        return place, np.append(joined.keys, -1)[place] == wanted
