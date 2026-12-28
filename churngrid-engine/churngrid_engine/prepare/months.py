"""Months on a calendar. A month after the 31st of January is the last day of February."""

import numpy as np

# As in the plan's prototype: the average length of a month, for "months until" and "months since"
MONTH = 30.44


def _split(day: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    days = np.asarray(day, np.int64).astype("datetime64[D]")
    month = days.astype("datetime64[M]")
    return month.astype(np.int64), (days - month.astype("datetime64[D]")).astype(np.int64)


def month_of(day: np.ndarray) -> np.ndarray:
    """Months since January 1970."""
    return _split(day)[0]


def add_months(day: np.ndarray, months: np.ndarray) -> np.ndarray:
    month, inside = _split(day)
    then = (month + months).astype("datetime64[M]")
    last = ((then + np.timedelta64(1, "M")).astype("datetime64[D]") - then.astype("datetime64[D]")).astype(
        np.int64
    ) - 1
    return then.astype("datetime64[D]").astype(np.int64) + np.minimum(inside, last)
