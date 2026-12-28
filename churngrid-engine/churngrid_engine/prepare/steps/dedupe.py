import polars as pl

from churngrid_engine.prepare.wording import many

from .kind import Step, StepKind


def one_for_each(
    rows: pl.DataFrame, by: str, blanks: pl.Series | None, start: str | None = None
) -> pl.DataFrame:
    """The most complete row of each, and the first of those that are equally complete. A client who came back
    has a row for each time, and there the latest start comes first. Without `blanks`, the last row."""
    if blanks is None:
        return rows.unique(by, keep="last", maintain_order=True)
    return (
        rows.with_columns(blanks.alias("blanks"))
        .sort(
            [start, "blanks"] if start else ["blanks"],
            descending=[True, False] if start else False,
            nulls_last=True,
            maintain_order=True,
        )
        .unique(by, keep="first", maintain_order=True)
        .drop("blanks")
    )


class Dedupe(StepKind):
    def title(self, step, asked):
        return "Remove repeated records"

    def why(self, step, seen):
        extra = seen.repeats["rows"].sum() - seen.repeats.height
        if not extra:
            return "No repeats today. It catches any that arrive later.", 0
        said = many(extra, "row repeats", "rows repeat")
        return f"{said} an ID already seen. The most complete row is kept.", extra

    def show(self, step: Step, seen):
        return {"repeats": seen.repeats.head(100).to_dicts()}
