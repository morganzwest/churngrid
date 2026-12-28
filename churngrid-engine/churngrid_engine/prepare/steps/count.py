from .kind import StepKind, fact


class Count(StepKind):
    def fact(self, step, asked):
        if not asked.dated(step.table):
            return None
        name = asked.table(step.table).name
        label = f"{name} in last {step.days} days"
        return fact(step, f"{step.table}:count:{step.days}", label, step.table, unit="count")

    def work(self, step, at):
        return at.count(step.table, step.days)

    def title(self, step, asked):
        return f"{asked.table(step.table).name} in the last {step.days} days"

    def why(self, step, seen):
        return f"How many rows are dated in the {step.days} days before the reference date.", None
