"""Rows of one record within some days, found by looking up places in sorted numbers.

Every window is added up by itself, in the order its rows are sorted. Sums that run through the whole table
would be quicker to write, but would round differently with other records beside it, and one record has to
give the same answer alone as among thousands (FR-60)."""

from collections.abc import Callable, Iterator

import numpy as np

type Days = np.ndarray
type Places = tuple[np.ndarray, np.ndarray]
# Which windows, and for each of their rows which of those it is in and where it is. Gives a number for each
# row
type Values = Callable[[slice, np.ndarray, np.ndarray], np.ndarray]

_BITS = 20
# Days are counted from 1970, and some are before it
_BEFORE = 1 << 19
AT_A_TIME = 4_000_000


def key(record: np.ndarray, day: Days) -> np.ndarray:
    """One number that sorts by record and then by day."""
    return (record.astype(np.int64) << _BITS) | (np.asarray(day, np.int64) + _BEFORE)


def first_of(record: np.ndarray) -> np.ndarray:
    """Before every day of a record, and after every day of the one before it."""
    return record.astype(np.int64) << _BITS


def day_of(keys: np.ndarray) -> Days:
    return (keys & ((1 << _BITS) - 1)) - _BEFORE


def record_of(keys: np.ndarray) -> np.ndarray:
    return keys >> _BITS


def between(keys: np.ndarray, record: np.ndarray, first: Days, end: Days) -> Places:
    """Where the rows of each record are that are dated from `first` up to, and not on, `end`."""
    return np.searchsorted(keys, key(record, first)), np.searchsorted(keys, key(record, end))


def _pairs(places: Places) -> Iterator[tuple[slice, np.ndarray, np.ndarray]]:
    """Every row of every window, some windows at a time: which windows, and for each row which of them and
    where."""
    start, end = places
    length = end - start
    total = np.concatenate([[0], np.cumsum(length)])
    first = 0
    while first < len(length):
        last = max(first + 1, int(np.searchsorted(total, total[first] + AT_A_TIME, "right")) - 1)
        some = length[first:last]
        which = np.repeat(np.arange(last - first), some)
        row = np.arange(total[last] - total[first]) + np.repeat(
            start[first:last] - (total[first:last] - total[first]), some
        )
        yield slice(first, last), which, row
        first = last


def mean(places: Places, values: Values) -> np.ndarray:
    """The average over each window. Unknown values are left out, and with none left the average is
    unknown."""
    out = np.full(len(places[0]), np.nan)
    for windows, which, row in _pairs(places):
        found = values(windows, which, row)
        there = ~np.isnan(found)
        many = windows.stop - windows.start
        count = np.bincount(which[there], minlength=many)
        total = np.bincount(which[there], weights=found[there], minlength=many)
        np.divide(total, count, out=out[windows], where=count > 0)
    return out
