from churngrid_engine.prepare.wording import many

from .kind import StepKind


class Dates(StepKind):
    """Dates were read when the copy was made, with the order of day and month that a person confirmed
    (FR-42). The step says so in the recipe, and there is nothing left to do."""

    def title(self, step, asked):
        return "Read dates in every format"

    def why(self, step, seen):
        columns = len(seen.columns("date"))
        return (
            f"{many(columns, 'date column is', 'date columns are')} read as days. "
            "Anything that is not a date counts as unknown.",
            None,
        )

    def show(self, step, seen):
        # As many as the contract has room for
        return {"columns": seen.columns("date")[:1000]}
