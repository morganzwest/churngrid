"""The recipe that fits a data map, before anybody has changed it (section 7.2)."""

import re
from collections.abc import Iterator
from typing import Any

import polars as pl
from churngrid_contract.models import Join, Recipe

from .looking import Seen
from .records import Asked
from .steps import STEPS
from .steps.late import says_paid
from .steps.spellings import merged
from .tables import called

# The most details taken from one table without dates, and the most averages from one with
DETAILS = 8
# As in the contract
MOST = 300
AVERAGES = 2
_AFTERWARDS = re.compile(r"reason|leaving|exit|cancel|churn|closed|^status$|stage", re.IGNORECASE)
# Company Number, company_no, CompanyReg, Companies House No, CRN or Registration number, never the name
COMPANY_NUMBER = "|".join(
    [
        r"compan(y|ies)[ _-]*(house|num|reg|no(?![a-z]))",
        r"(?<![a-z])crn(?![a-z])",
        r"registration[ _-]*(num|no(?![a-z]))",
    ]
)
# Yes means paid in a column with such a name, and not in one such as Paid late
_IS_PAID = re.compile(r"^(is[ _-]*)?(fully[ _-]*)?(paid|settled)([ _-]*in[ _-]*full)?\??$", re.IGNORECASE)
_MAY_SAY_PAID = re.compile(r"status|state|paid|payment|settled", re.IGNORECASE)
_AN_ID = re.compile(r"(^|_)id$|[a-z]Id$", re.IGNORECASE)


def suggest(asked: Asked) -> Recipe:
    """Everything that can be worked out from the map. What sends something outside starts switched off."""
    steps = [{"id": f"s{i}", "on": True, **step} for i, step in enumerate(_steps(Seen(asked)), 1)]
    return Recipe.model_validate({"steps": steps[:MOST]})


def describe(asked: Asked) -> list[dict[str, Any]]:
    """The steps of a recipe with a title, the reason and what each finds in the newest copies."""
    seen = Seen(asked)
    out = []
    for step in asked.recipe.steps:
        kind = STEPS[step.kind]
        why, count = kind.why(step, seen)
        out.append(
            {
                "step": step.model_dump(),
                "title": kind.title(step, asked)[:300],
                "why": why[:1000],
                "count": count,
            }
        )
    return out


def _steps(seen: Seen) -> Iterator[dict[str, Any]]:
    map_, main = seen.asked.map, seen.asked.main
    use = [c.name for c in map_.columns if c.use == "use" and c.name in main.types]
    joins = [j for j in map_.joins if j.on]
    yield {"kind": "dedupe"}
    if any(j.by == "id" for j in joins):
        yield {"kind": "tidy_ids"}
    if seen.columns("date"):
        yield {"kind": "dates"}
    for column in use:
        if main.types[column] == "category" and (fix := merged(seen.counts(column))):
            yield {
                "kind": "spellings",
                "column": column,
                "fix": [
                    {"was": was, "becomes": to, "suggested": to}
                    for was, to in fix.items()
                    if len(was) <= 200 and len(to) <= 200
                ][:1000],
            }
    if any(c["blank"] for c in seen.columns(used=True)):
        yield {"kind": "blanks"}
    yield from ({"kind": "join", "table": j.table} for j in joins)
    if map_.start:
        yield {"kind": "tenure"}
        if map_.term:
            yield {"kind": "renewal"}
    size = _first(main.types, "number", r"employee|staff|headcount|seats")
    if map_.money and size and size != map_.money and {map_.money, size} <= seen.asked.allowed:
        yield {"kind": "ratio", "over": map_.money, "under": size}
    for join in joins:
        # Until a name is approved, nothing would come of it
        if seen.asked.usable(join) and (join.by == "id" or seen.matches[join.table][1].approved):
            yield from _dated(seen, join) if join.date else _details(seen, join)
    left_out = {c.name for c in map_.columns if c.use in ("after", "overwritten")}
    if company := _first({c: t for c, t in main.types.items() if c not in left_out}, None, COMPANY_NUMBER):
        yield {"kind": "companies", "column": company, "on": False}


def _first(types: Any, kind: str | None, pattern: str) -> str | None:
    found = (c for c, held in types.items() if kind in (None, held) and re.search(pattern, c, re.IGNORECASE))
    return next(found, None)


def _dated(seen: Seen, join: Join) -> Iterator[dict[str, Any]]:
    types, table = seen.asked.table(join.table).types, join.table
    due, paid = _first(types, "date", "due"), _first(types, "date", "paid")
    bills = bool(due and paid)
    if bills:
        status = _status(seen, table)
        by = {"status": status} if status else {}
        yield {"kind": "late", "table": table, "due": due, "paid": paid, "days": 180, **by}
    else:
        yield {"kind": "count", "table": table, "days": 90}
        yield {"kind": "trend", "table": table, "days": 90}
    # Bills arrive every month whatever happens, so the last one says little
    yield {"kind": "since", "table": table, "on": not bills}
    if bills:
        return
    numbers = [
        c
        for c, held in types.items()
        if held == "number" and c != join.column and not _AN_ID.search(c) and seen.different(table, c) > 2
    ]
    yield from ({"kind": "mean", "table": table, "column": c, "days": 90} for c in numbers[:AVERAGES])


def _status(seen: Seen, table: str) -> str | None:
    """The column that says which rows are paid, whether or not it says so of any without a day by now."""
    held = seen.asked.table(table)
    for name, kind in held.types.items():
        if kind == "yes_no" and _IS_PAID.search(name):
            return name
        if kind == "category" and _MAY_SAY_PAID.search(name):
            text = pl.col(called("text", name))
            says = says_paid(text) | (text.str.to_lowercase() == "unpaid")
            if held.newest([("text", name)]).select(says.any()).item():
                return name
    return None


def _details(seen: Seen, join: Join) -> Iterator[dict[str, Any]]:
    table = join.table
    found = [
        c
        for c, held in seen.asked.table(table).types.items()
        if held in ("category", "yes_no", "number")
        and c != join.column
        and not _AN_ID.search(c)
        and not _AFTERWARDS.search(c)
        # A different value on every row says who it is, and nothing about them
        and seen.different(table, c) < seen.height(table)
    ]
    yield from ({"kind": "lookup", "table": table, "column": c} for c in found[:DETAILS])
