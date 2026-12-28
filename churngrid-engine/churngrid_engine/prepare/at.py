"""What was known about some records on some days. Steps work facts out from this and from nothing else."""

from functools import cached_property

import numpy as np
import polars as pl

from . import windows
from .records import Joined, Ready, as_numbers, day_number
from .tables import called
from .windows import Days, Places

_ALWAYS = (1 << 19) - 1


class At:
    def __init__(self, ready: Ready, record: np.ndarray, day: Days) -> None:
        self._ready = ready
        self.asked = ready.asked
        self.record = record
        self.day = day
        self._now = day >= day_number(ready.asked.today)

    @cached_property
    def _row(self) -> np.ndarray:
        """The newest copy made before each day that holds the record, or else the first one that does. As of
        today it is the copy in use, even when it was made this morning."""
        main = self._ready.main
        until = np.where(self._now, _ALWAYS, self.day)
        last = np.searchsorted(main.keys, windows.key(self.record, until)) - 1
        return np.maximum(last, main.first[self.record])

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

    def joined(self, table: str) -> Joined:
        return self._ready.joined[table]

    def until(self, table: str) -> Days:
        """Each reference date, or the last day that the table can speak for. "None since then" would be a
        guess, and a wrong one for everybody at once."""
        span = self.joined(table).span
        assert span is not None  # noqa: S101
        return np.minimum(self.day, np.where(self._now, span.until, span.taken))

    def before(self, table: str, days: int, skip: int = 0) -> Places:
        """Rows dated in the `days` before each reference date, or before the day `skip` days earlier. Never
        on it."""
        end = self.until(table) - skip
        return windows.between(self.joined(table).keys, self.record, end - days, end)

    def count(self, table: str, days: int, skip: int = 0) -> np.ndarray:
        """Not matched is not the same as none (FR-118), and neither is a time before the table began."""
        first, end = self.before(table, days, skip)
        joined = self.joined(table)
        assert joined.span is not None  # noqa: S101
        there = joined.known[self.record] & (self.until(table) - skip - days >= joined.span.first)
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
        copy = np.searchsorted(joined.taken, self.day) - 1
        copy = np.where(self._now, len(joined.taken) - 1, np.maximum(copy, 0))
        wanted = copy * len(self._ready.main.records) + self.record
        place = np.searchsorted(joined.keys, wanted)
        return place, np.append(joined.keys, -1)[place] == wanted
