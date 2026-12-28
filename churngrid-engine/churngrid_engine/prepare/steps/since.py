import numpy as np

from churngrid_engine.prepare import windows
from churngrid_engine.prepare.wording import singular

from .kind import StepKind, fact


class Since(StepKind):
    def fact(self, step, asked):
        if not asked.dated(step.table):
            return None
        return fact(step, f"{step.table}:since", self.title(step, asked), step.table, unit="days")

    def work(self, step, at):
        keys = at.joined(step.table).keys
        day = at.until(step.table)
        last = np.searchsorted(keys, windows.key(at.record, day)) - 1
        # The row before may belong to another record, or there may be none at all
        there = (last >= 0) & (last >= np.searchsorted(keys, windows.first_of(at.record)))
        out = np.full(len(last), np.nan)
        out[there] = day[there] - windows.day_of(keys[last[there]])
        return out

    def title(self, step, asked):
        return f"Days since last {singular(asked.name(step.table).lower())}"

    def why(self, step, seen):
        return "Shows who has gone quiet.", None
