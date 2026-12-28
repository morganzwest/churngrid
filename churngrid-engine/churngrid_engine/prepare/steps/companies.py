import numpy as np

from .kind import StepKind, fact

YEAR = 365.25


class Companies(StepKind):
    """What Companies House says (FR-57). The app asks and turns the filing history into days, because the
    engine reaches nothing outside. Here each day is judged by those days."""

    # A register says itself since when something is so
    dated = True

    def wants(self, step, asked):
        return [("text", step.column)]

    def facts(self, step, asked):
        uses = {column.name: column.use for column in asked.map.columns}
        if step.column not in asked.main.types or uses.get(step.column) in ("after", "overwritten"):
            return []
        main = asked.map.main
        return [
            fact(step, "company:age", "Company age", main, unit="years"),
            fact(step, "company:overdue", "Accounts overdue", main, kind="yes_no"),
        ]

    def work_one(self, step, made, at):
        found, answers = at.company(step.column)
        if made.key == "company:age":
            age = (np.fmin(at.day, answers.closed[found]) - answers.created[found]) / YEAR
            return np.where(age >= 0, age, np.nan)
        # A comparison with an unknown day is never true
        told = (at.day >= answers.first[found]) & (at.day <= answers.last[found])
        late = np.zeros(len(at.day), bool)
        for start, end in answers.late:
            late |= (at.day >= start[found]) & (at.day <= end[found])
        return np.where(told, late.astype(np.float64), np.nan)

    def title(self, step, asked):
        return "Company age and overdue accounts"

    def why(self, step, seen):
        return (
            "From the public Companies House register. Sends company numbers outside ChurnGrid, "
            "so it starts switched off.",
            None,
        )
