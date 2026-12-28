from .kind import StepKind


class NotYet(StepKind):
    """Companies House (FR-57) and Jev (FR-58). Neither may be asked from here, because the engine reaches
    nothing outside. Their answers will arrive as tables, with a day on each row, and then be worked out like
    any other."""

    def title(self, step, asked):
        return "Company age and overdue accounts" if step.kind == "companies" else step.name

    def why(self, step, seen):
        if step.kind == "companies":
            return (
                "From the public Companies House register. Sends company numbers outside ChurnGrid, "
                "so it starts switched off.",
                None,
            )
        return step.question, None
