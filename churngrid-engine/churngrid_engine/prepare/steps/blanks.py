from churngrid_engine.prepare.wording import label, listed

from .kind import StepKind


class Blanks(StepKind):
    """A blank stays a blank from the copy to the model (FR-54). The step says so in the recipe, and does
    nothing."""

    def title(self, step, asked):
        return "Mark blanks as unknown"

    def why(self, step, seen):
        blank = [c for c in seen.columns(used=True) if c["blank"]]
        said = "A blank stays a blank, and the model learns what a blank means. Nothing is invented."
        if blank:
            said = f"{listed([label(c['name']) for c in blank])}: {said[0].lower()}{said[1:]}"
        return said, sum(c["blank"] for c in blank)

    def show(self, step, seen):
        return {"columns": [c for c in seen.columns(used=True) if c["blank"]]}
