import numpy as np

from churngrid_engine.prepare.months import MONTH
from churngrid_engine.prepare.wording import label

from .kind import StepKind, fact


class Tenure(StepKind):
    def wants(self, step, asked):
        return [("day", asked.map.start)]

    def fact(self, step, asked):
        start = asked.map.start
        if start is None:
            return None
        known = asked.main.taken[0]
        called = label(start).lower()
        # A column called Client Since would make "since client since"
        name = f"Months since {'the start' if called.endswith('since') else called}"
        return fact(step, "tenure", name, asked.map.main, unit="months", known_from=known)

    def work(self, step, at):
        return np.maximum(0, (at.day - at.start) / MONTH)

    def title(self, step, asked):
        return "Time since the start"

    def why(self, step, seen):
        return "Months from the start date to the reference date.", None
