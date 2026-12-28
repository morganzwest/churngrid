import numpy as np

from churngrid_engine.prepare.wording import label, one_of

from .kind import StepKind, fact


class Ratio(StepKind):
    def wants(self, step, asked):
        return [("number", step.over), ("number", step.under)]

    def fact(self, step, asked):
        # A column that was left out must not come back in through a sum
        if not {step.over, step.under} <= asked.allowed:
            return None
        unit = "money" if step.over == asked.map.money else "none"
        known = asked.main.taken[0]
        return fact(
            step, f"ratio:{step.over}/{step.under}", _name(step), asked.map.main, unit=unit, known_from=known
        )

    def work(self, step, at):
        over, under = at.number(step.over), at.number(step.under)
        return np.divide(over, under, out=np.full(len(over), np.nan), where=under > 0)

    def title(self, step, asked):
        return _name(step)

    def why(self, step, seen):
        return f"{label(step.over)} divided by {label(step.under).lower()}.", None


def _name(step):
    return f"{label(step.over)} per {one_of(step.under)}"
