"""Which rows teach and which ones test (FR-69)."""

from dataclasses import dataclass
from datetime import date

import polars as pl

from churngrid_engine.facts import AS_OF, OUTCOME

from .learning import sides


@dataclass(frozen=True)
class Split:
    train: pl.DataFrame
    test: pl.DataFrame
    # Rows used for neither, because their outcomes overlap the test
    gap: int
    # The first and last month of the test. None when it was split at random
    months: tuple[date, date] | None


def split(rows: pl.DataFrame, horizon: int, dated: bool) -> Split:
    dates = rows[AS_OF].unique().sort()
    # With fewer than six dates, three of them would be more than half
    return _by_time(rows, dates, horizon) if dated and len(dates) >= 6 else _at_random(rows)


def _by_time(rows: pl.DataFrame, dates: pl.Series, horizon: int) -> Split:
    n = max(3, round(len(dates) * 0.25))
    yes = rows.filter(pl.col(OUTCOME))[AS_OF]
    while n < len(dates) // 2 and (yes >= dates[-n]).sum() < 25:
        n += 1
    first = dates[-n]
    # A row to learn from has to be settled before the test starts
    settled = pl.col(AS_OF).dt.offset_by(f"{horizon}d") <= first
    train, test = rows.filter(settled), rows.filter(pl.col(AS_OF) >= first)
    return Split(train, test, rows.height - train.height - test.height, (first, dates[-1]))


def _at_random(rows: pl.DataFrame) -> Split:
    # The same records every time, so that two versions of one dataset had the same test
    held = pl.Series(sides(rows, 4, "test") == 0)
    return Split(rows.filter(~held), rows.filter(held), 0, None)
