"""What the app can ask with a job of kind `watch`. Each runs in a process of its own."""

import base64
import json
from collections.abc import Callable
from datetime import date
from typing import Any

import polars as pl
import pyarrow.parquet as pq
from churngrid_contract.models import (
    DriftRequest,
    DriftResult,
    ForecastRequest,
    ForecastResult,
    ImpactRequest,
    ImpactResult,
    PastRequest,
    PastResult,
    PastRun,
    Prepared,
)
from churngrid_service.errors import CannotDoError
from churngrid_service.files import fetch_sealed
from churngrid_service.sealed import Sealed

from churngrid_engine.facts import RECORD
from churngrid_engine.models.jobs import opened
from churngrid_engine.models.scoring import fitting
from churngrid_engine.prepare import facts_today, records_today

from .drift import drift
from .forecast import forecast
from .impact import Contact, Run, compare, effect
from .past import came_true, over

# The results of one run
LARGEST = 1024**3
type Report = Callable[[int], None]


def run(body: dict[str, Any], report: Report) -> dict[str, Any]:
    text = json.dumps(body)
    match body.get("do"):
        case "drift":
            return _drift(DriftRequest.model_validate_json(text), report)
        case "past":
            return _past(PastRequest.model_validate_json(text), report)
        case "forecast":
            return _forecast(ForecastRequest.model_validate_json(text))
        case "impact":
            return _impact(ImpactRequest.model_validate_json(text), report)
        case _:
            raise CannotDoError("The engine does not know how to do this.")


def _drift(asked: DriftRequest, report: Report) -> dict[str, Any]:
    version = opened(asked.bundle)
    rows = fitting(version, facts_today(asked.prepared, report))
    about = version.manifest
    return _said(DriftResult, {"records": rows.height, "facts": drift(about.facts, about.known, rows)})


def _past(asked: PastRequest, report: Report) -> dict[str, Any]:
    records, until = _followed(asked.prepared)
    done = [one for one in asked.runs if over(one.as_of, one.horizon, until)]
    checked = []
    for at, one in enumerate(sorted(done, key=lambda one: one.as_of)):
        report(20 + 79 * at // len(done))
        scores = _results(one, [RECORD, "probability"])
        checked.append({"id": one.id, **came_true(scores, records, one.as_of, one.horizon, one.high)})
    return _said(PastResult, {"runs": checked, "waiting": len(asked.runs) - len(done)})


def _forecast(asked: ForecastRequest) -> dict[str, Any]:
    nothing = {"total": 0, "months": [], "miss": 0, "records": 0, "no_money": 0, "movers": [], "owners": []}
    missing = None
    if asked.map.outcome.kind != "date":
        missing = "dates"
    elif asked.map.money is None:
        missing = "money"
    else:
        scores = _results(asked.run)
        windows = [int(name[7:]) for name in scores.columns if name.startswith("within_")]
        if len(windows) < 2:
            missing = "windows"
        elif not (scores["money"] > 0).any():
            missing = "records"
    if missing:
        return _said(ForecastResult, {"missing": missing, **nothing})
    months = [(month.expected, month.left) for month in asked.dates]
    return _said(ForecastResult, {"missing": None, **forecast(scores, windows, months)})


def _impact(asked: ImpactRequest, report: Report) -> dict[str, Any]:
    records, until = _followed(asked.prepared)
    contacts = [Contact(each.id, each.record_id, each.at, each.kind) for each in asked.contacts]
    runs = [
        Run(one.as_of, lambda one=one: _results(one, [RECORD, "probability"]))
        for one in asked.runs
        if one.horizon == asked.prepared.horizon
    ]
    report(20)
    pairs, not_used = compare(contacts, runs, records, asked.prepared.horizon, until)
    kinds: dict[str, list[Any]] = {}
    for pair in pairs:
        kinds.setdefault(pair.contact.kind, []).append(pair)
    fees = records.filter(pl.col(RECORD).is_in({pair.contact.record for pair in pairs}), pl.col("money") > 0)
    most = sorted(kinds, key=lambda kind: (-len(kinds[kind]), kind))[:100]
    said = {
        "all": effect(pairs),
        "kinds": [{"kind": kind, **effect(kinds[kind])} for kind in most],
        "money": fees["money"].mean(),
        "not_used": not_used,
        "compared": [
            {
                "id": pair.contact.id,
                "chance": pair.chance,
                "left": pair.left,
                "similar": len(pair.others),
                "similar_left": sum(pair.others_left),
            }
            for pair in pairs
        ],
    }
    return _said(ImpactResult, said)


def _followed(prepared: Prepared) -> tuple[pl.DataFrame, date]:
    """Everybody, and the day the data goes up to. Nothing is known about any day after the newest copy."""
    if prepared.map.outcome.kind != "date":
        raise CannotDoError("This needs the day of each outcome. This question is answered with yes or no.")
    main = next(table for table in prepared.tables if table.table == prepared.map.main)
    return records_today(prepared), min(prepared.today, max(copy.taken for copy in main.copies))


def _results(run: PastRun, columns: list[str] | None = None) -> pl.DataFrame:
    given = run.results
    with fetch_sealed(given, LARGEST) as file:
        table = pq.read_table(Sealed(file, base64.b64decode(given.key), given.size or 0), columns=columns)
    return pl.DataFrame(pl.from_arrow(table))


def _said(message: Any, body: dict[str, Any]) -> dict[str, Any]:
    """Exactly what the contract allows, or nothing."""
    return json.loads(message.model_validate(body).to_json())
