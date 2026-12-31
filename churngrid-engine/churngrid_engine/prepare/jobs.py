"""What the app can ask with a job of kind `prepare`. Each runs in a process of its own
(`churngrid_service.work`)."""

import json
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import polars as pl
from churngrid_contract.models import (
    Checked,
    CheckRequest,
    DatasetEraseRequest,
    DatasetEraseResult,
    DatasetRequest,
    DatasetResult,
    Described,
    FactsPreview,
    PreviewRequest,
    Recipe,
    Shown,
    ShowRequest,
    SuggestRequest,
)
from churngrid_service.errors import CannotDoError

from churngrid_engine.dataset import contacted, erase, save
from churngrid_engine.facts import AS_OF, OUTCOME, PREPARE_VERSION, RECORD, Facts

from . import everyone, history, prepare
from .checking import check, stops
from .looking import Seen
from .records import Asked, Ready, gather
from .steps import CLEANING, STEPS
from .suggesting import describe, suggest
from .tables import called

type Report = Callable[[int], None]
# How many records are shown when nobody asked for any in particular
SOME, FEW = 8, 5
# How much of one text is shown
LONGEST = 200
# A line of an answer holds 8 MB
LARGEST = 7_500_000


def run(body: dict[str, Any], report: Report) -> dict[str, Any]:
    # A day is text in JSON, and only the reading of JSON makes a day of it
    text = json.dumps(body)
    match body.get("do"):
        case "suggest" | "describe":
            return _described(SuggestRequest.model_validate_json(text))
        case "show":
            return _shown(ShowRequest.model_validate_json(text))
        case "preview":
            return _preview(PreviewRequest.model_validate_json(text), report)
        case "check":
            return _checked(CheckRequest.model_validate_json(text), report)
        case "dataset":
            return _dataset(DatasetRequest.model_validate_json(text), report)
        case "erase":
            asked = DatasetEraseRequest.model_validate_json(text)
            return _said(DatasetEraseResult, erase(asked.file, asked.into, {one.root for one in asked.ids}))
        case _:
            raise CannotDoError("ChurnGrid is being updated. Try again in a few minutes.")


def _described(given: SuggestRequest) -> dict[str, Any]:
    asked = Asked.of(given.data)
    if given.do == "suggest":
        asked = replace(asked, recipe=suggest(asked))
    return _said(Described, {"steps": describe(asked)})


def _shown(given: ShowRequest) -> dict[str, Any]:
    asked = Asked.of(given.data)
    step = next((s for s in asked.recipe.steps if s.id == given.step), None)
    if step is None:
        raise CannotDoError("This step is not in the recipe any more.")
    step = step.model_copy(update={"on": True})
    # As if it were on, together with what it needs, and without the work of the others
    table = getattr(step, "table", None)
    needed = [
        s.model_copy(update={"on": True}) if s.kind == "join" else s
        for s in asked.recipe.steps
        if s.id != step.id and (s.kind in CLEANING or (s.kind == "join" and s.table == table))
    ]
    alone = replace(asked, recipe=Recipe(steps=[*needed, step]))
    seen = Seen(alone)
    kind = STEPS[step.kind]
    why, count = kind.why(step, seen)
    title = kind.title(step, asked)[:300]
    about = {"step": step.model_dump(), "title": title, "why": why[:1000], "count": count}
    out: dict[str, Any] = {"step": about, **kind.show(step, seen)}
    if facts := kind.facts(step, alone):
        ready = gather(alone)
        made = prepare(ready, everyone(ready).sort(RECORD).head(FEW))
        made = Facts(tuple(facts), made.rows)
        out |= {"facts": [fact.model_dump(mode="json") for fact in facts], "rows": _rows(ready, made)}
    return _said(Shown, out)


def _preview(given: PreviewRequest, report: Report) -> dict[str, Any]:
    ready = gather(Asked.of(given.data))
    report(60)
    today = everyone(ready)
    made = prepare(ready, today, now=True)
    if given.records:
        wanted = pl.DataFrame({RECORD: [record.root for record in given.records]}).with_columns(
            pl.lit(ready.asked.today).alias(AS_OF)
        )
        some = prepare(ready, wanted)
    else:
        some = Facts(made.facts, made.rows.head(SOME))
    known = [{"fact": f.model_dump(mode="json"), "known": made.rows[f.key].count()} for f in made.facts]
    return _said(FactsPreview, {"records": made.rows.height, "facts": known, "rows": _rows(ready, some)})


def _checked(given: CheckRequest, report: Report) -> dict[str, Any]:
    ready = gather(Asked.of(given.data))
    report(50)
    return _said(Checked, {"checks": check(ready, history(ready, given.data.horizon))})


def _dataset(given: DatasetRequest, report: Report) -> dict[str, Any]:
    ready = gather(Asked.of(given.data))
    report(40)
    past = history(ready, given.data.horizon)
    report(70)
    checks = check(ready, past)
    if stops(checks):
        return _said(DatasetResult, {"checks": checks})
    found, size = save(past, given.into)
    made = {
        "fingerprint": found,
        "size": size,
        "rows": past.rows.height,
        "records": past.rows[RECORD].n_unique(),
        "outcomes": past.rows.filter(OUTCOME)[RECORD].n_unique(),
        "from": str(past.rows[AS_OF].min()),
        "to": str(past.rows[AS_OF].max()),
        "prepare": PREPARE_VERSION,
        "contacted": contacted(past, ((each.record_id, each.at) for each in given.contacts)),
        "facts": [fact.model_dump(mode="json") for fact in past.facts],
    }
    return _said(DatasetResult, {"checks": checks, "dataset": made})


def _rows(ready: Ready, made: Facts) -> list[dict[str, Any]]:
    """In the order they were made, each with the name that people know the record by."""
    name = ready.asked.map.name
    names: dict[str, str | None] = {}
    if name:
        newest = ready.main.newest
        names = dict(zip(newest[RECORD], newest[called("text", name)], strict=True))
    columns = [_values(made.rows[f.key], f.kind) for f in made.facts]
    return [
        {
            "record_id": record,
            "name": (names.get(record) or "")[:300] or None,
            "values": [c[i] for c in columns],
        }
        for i, record in enumerate(made.rows[RECORD])
    ]


def _values(column: pl.Series, kind: str) -> list[Any]:
    if kind == "category":
        return column.str.head(LONGEST).to_list()
    return (column.cast(pl.Boolean) if kind == "yes_no" else column).to_list()


def _said(message: Any, body: dict[str, Any]) -> dict[str, Any]:
    """Exactly what the contract allows, or nothing."""
    said = json.loads(message.model_validate_json(json.dumps(body)).to_json())
    if len(json.dumps(said)) > LARGEST:
        raise CannotDoError("This is too much to show at once. Ask for fewer records.")
    return said
