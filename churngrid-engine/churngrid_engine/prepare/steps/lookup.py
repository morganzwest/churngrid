from churngrid_engine.prepare.tables import called
from churngrid_engine.prepare.wording import label

from .kind import StepKind, fact


class Lookup(StepKind):
    """A detail out of a table with no dates and one row for each record (FR-113)."""

    def wants(self, step, asked):
        return [(asked.kind(step.table, step.column), step.column)]

    def fact(self, step, asked):
        join = asked.joins.get(step.table)
        if join is None or join.date:
            return None
        table = asked.table(step.table)
        return fact(
            step,
            f"{step.table}:lookup:{step.column}",
            label(step.column),
            step.table,
            kind={"text": "category", "yes": "yes_no", "number": "number"}[
                asked.kind(step.table, step.column)
            ],
            column=step.column,
            known_from=table.taken[0],
        )

    def work(self, step, at):
        return at.looked_up(step.table, called(at.asked.kind(step.table, step.column), step.column))

    def title(self, step, asked):
        return label(step.column)

    def why(self, step, seen):
        return (
            f"From {seen.asked.table(step.table).name.lower()}, which has no dates. What the first copy "
            "holds stands in for the days before it, so it is marked “past values not known”.",
            None,
        )
