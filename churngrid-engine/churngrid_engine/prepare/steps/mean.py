import re

from churngrid_engine.prepare import windows
from churngrid_engine.prepare.wording import label

from .kind import StepKind, fact


class Mean(StepKind):
    def wants(self, step, asked):
        return [("number", step.column)]

    def fact(self, step, asked):
        if not asked.dated(step.table):
            return None
        unit = "hours" if re.search("hour", step.column, re.IGNORECASE) else "none"
        name = f"{self.title(step, asked)} ({step.days} days)"
        return fact(step, f"{step.table}:mean:{step.column}:{step.days}", name, step.table, unit=unit)

    def work(self, step, at):
        values = at.joined(step.table).numbers("number", step.column)
        return windows.mean(at.before(step.table, step.days), lambda _, __, row: values[row])

    def title(self, step, asked):
        return f"Average {label(step.column).lower()} in {asked.name(step.table).lower()}"

    def why(self, step, seen):
        table = seen.asked.name(step.table).lower()
        return f"Average over the last {step.days} days of {table}.", None
