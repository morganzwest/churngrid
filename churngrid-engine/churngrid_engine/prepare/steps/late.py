import numpy as np
import polars as pl

from churngrid_engine.prepare import windows
from churngrid_engine.prepare.tables import called

from .kind import StepKind, fact

# What a column says of a row that is paid, and "true" is its yes. Anything else is not taken for it
PAID = ["paid", "fully paid", "paid in full", "settled", "true"]


def says_paid(text):
    return text.str.to_lowercase().str.replace_all(r"[\s_-]+", " ").is_in(PAID).fill_null(False)


def without_a_day(step, rows):
    """Which rows are paid, and nobody knows since when."""
    if step.status is None:
        return np.zeros(rows.height, bool)
    paid = says_paid(pl.col(called("text", step.status)))
    return rows.select(paid & pl.col(called("day", step.paid)).is_null()).to_series().to_numpy()


class Late(StepKind):
    """Something paid after the reference date was not yet paid on it, so it is late up to that day (FR-61).
    What was not due yet is neither late nor on time, and neither is what was paid on a day that nobody
    knows."""

    def wants(self, step, asked):
        return [("day", step.due), ("day", step.paid), *([("text", step.status)] if step.status else [])]

    def fact(self, step, asked):
        if not asked.dated(step.table):
            return None
        return fact(
            step, f"{step.table}:late:{step.paid}:{step.days}", _name(step, asked), step.table, unit="days"
        )

    def work(self, step, at):
        joined = at.joined(step.table)
        due, paid = joined.numbers("day", step.due), joined.numbers("day", step.paid)
        due = np.where(without_a_day(step, joined.rows), np.nan, due)

        until = at.until(step.table)

        def days_late(which, row, some):
            day = until[some][which]
            settled = np.where(paid[row] < day, paid[row], day)
            # Unknown stays unknown, because NaN is not above zero and not below
            return np.where(due[row] < day, np.maximum(0, settled - due[row]), np.nan)

        return windows.mean(
            at.before(step.table, step.days), lambda some, which, row: days_late(which, row, some)
        )

    def title(self, step, asked):
        return f"Average days late on {asked.name(step.table).lower()}"

    def why(self, step, seen):
        left = " What is paid without a day is left out." if step.status else ""
        return f"Of what fell due, over the {step.days} days before the reference date.{left}", None


def _name(step, asked):
    return f"Average days late ({asked.table(step.table).name.lower()})"
