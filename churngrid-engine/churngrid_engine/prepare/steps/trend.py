from .kind import StepKind, fact


class Trend(StepKind):
    def fact(self, step, asked):
        if not asked.dated(step.table):
            return None
        label = f"Change in {asked.table(step.table).name.lower()} ({step.days} days)"
        return fact(step, f"{step.table}:trend:{step.days}", label, step.table, unit="count")

    def work(self, step, at):
        return at.count(step.table, step.days) - at.count(step.table, step.days, skip=step.days)

    def title(self, step, asked):
        return f"Change in {asked.table(step.table).name.lower()}"

    def why(self, step, seen):
        return f"The last {step.days} days compared with the {step.days} days before.", None
