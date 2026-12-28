from churngrid_engine.prepare.wording import many

from .kind import StepKind


class Joining(StepKind):
    """The rows find their record in `matching`. Here is what came of it."""

    def title(self, step, asked):
        return f"Join {asked.name(step.table)}"

    def why(self, step, seen):
        if step.table not in seen.matches:
            return "The data map does not join this table, so nothing is used from it.", None
        join, found = seen.matches[step.table]
        if join.by == "name":
            if not found.approved:
                return "Matched by name. Nothing is used until you approve the matches in the data map.", 0
            return (
                f"Matched on {join.column}, by name. {found.approved:,} of "
                f"{many(found.values.height, 'name')} are approved, and only those are used.",
                found.matched,
            )
        same = join.main == seen.asked.map.id
        on = f"Matched on {join.column}." if same else f"{join.column} is matched to {join.main}."
        share = round(100 * found.matched / found.rows) if found.rows else 0
        if join.date and not seen.asked.usable(join):
            use = "The outcome has no day, so nobody can say which rows came before it. Shown but not used."
        elif join.date:
            use = "Only rows dated before each reference date are counted."
        elif join.single:
            use = "It has no dates, so past values are not known."
        else:
            use = "It has no dates and several rows for a record, so it is shown but not used."
        return f"{on} {share}% of rows have a match. {use}", found.matched

    def show(self, step, seen):
        if step.table not in seen.matches:
            return {}
        _, found = seen.matches[step.table]
        return {
            "join": {
                "rows": found.rows,
                "matched": found.matched,
                "tidied": found.tidied,
                "shared": found.match.shared,
                "clashing": found.match.clashing,
                "examples": found.examples,
            }
        }
