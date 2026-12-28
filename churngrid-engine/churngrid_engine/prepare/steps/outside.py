from .kind import StepKind


class NotYet(StepKind):
    """Jev (FR-58). It may not be asked from here, because the engine reaches nothing outside. Its answers
    will arrive with the tables, and then be worked out like any other."""

    def title(self, step, asked):
        return step.name

    def why(self, step, seen):
        return step.question, None
