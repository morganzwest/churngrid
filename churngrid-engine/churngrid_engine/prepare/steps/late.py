import numpy as np

from churngrid_engine.prepare import windows

from .kind import StepKind, fact


class Late(StepKind):
    """Something paid after the reference date was not yet paid on it, so it is late up to that day (FR-61).
    What was not due yet is neither late nor on time."""

    def wants(self, step, asked):
        return [("day", step.due), ("day", step.paid)]

    def fact(self, step, asked):
        if not asked.dated(step.table):
            return None
        return fact(
            step, f"{step.table}:late:{step.paid}:{step.days}", _name(step, asked), step.table, unit="days"
        )

    def work(self, step, at):
        joined = at.joined(step.table)
        due, paid = joined.numbers("day", step.due), joined.numbers("day", step.paid)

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
        return f"Of what fell due, over the {step.days} days before the reference date.", None


def _name(step, asked):
    return f"Average days late ({asked.table(step.table).name.lower()})"
