from churngrid_engine.prepare.wording import many

from .kind import StepKind


class TidyIds(StepKind):
    """The tidying itself is in `matching`, because an exact match always comes first (FR-114)."""

    def title(self, step, asked):
        return "Tidy IDs before matching"

    def why(self, step, seen):
        found = [one for join, one in seen.matches.values() if join.by == "id"]
        rows = sum(one.tidied for one in found)
        clashing = sum(one.match.clashing for one in found)
        said = (
            f"{many(rows, 'row finds its', 'rows find their')} record only when capitals, leading zeros, "
            "spaces and dashes are ignored."
            if rows
            else "No differences today. Stays on to catch future ones."
        )
        if clashing:
            said += (
                f" {many(clashing, 'ID')} would become the same as another, "
                "so those are matched exactly as written."
            )
        return said, rows

    def show(self, step, seen):
        return {"changes": seen.tidied_ids()}
