"""The jobs of kind `watch`, as the app asks for them."""

import json
from datetime import date, timedelta
from typing import Any

import polars as pl
import pytest
from churngrid_contract.models import DriftResult, ForecastResult, ImpactResult, PastResult, Prepared
from churngrid_service.errors import CannotDoError
from conftest import Storage
from golden import LATE, STAFFED, frame
from models.stored import version_of

from churngrid_engine.facts import HAPPENED, RECORD
from churngrid_engine.prepare import records_today
from churngrid_engine.watching.jobs import run

TODAY = date.fromisoformat(STAFFED["today"])


def ask(message: Any, body: dict[str, Any]) -> Any:
    got = run(json.loads(json.dumps(body, default=str)), lambda _: None)
    return message.model_validate_json(json.dumps(got))


def past_run(storage: Storage, name: str, days: int, rows: pl.DataFrame, horizon: int = 90) -> dict[str, Any]:
    about = {
        "id": name,
        "version": "1",
        "as_of": TODAY - timedelta(days=days),
        "horizon": horizon,
        "high": 0.5,
    }
    return {**about, "results": storage.put(name, rows)}


def everybody() -> pl.DataFrame:
    """Each client of the made-up company with the same chance."""
    clients = frame(STAFFED["tables"][0])
    names = {"id": STAFFED["map"]["id"], "money": STAFFED["map"]["money"], "owner": STAFFED["map"]["owner"]}
    return clients.select(
        pl.col(names["id"]).alias(RECORD),
        pl.col(names["money"]).cast(pl.Float64).alias("money"),
        (pl.col(names["owner"]) if names["owner"] else pl.lit("Team A")).alias("owner"),
        probability=pl.lit(0.2),
        within_30=pl.lit(0.1),
        within_90=pl.lit(0.2),
    ).unique(RECORD, maintain_order=True)


def test_drift_of_the_data_it_learned_from(storage: Storage) -> None:
    data = storage.prepared(LATE)
    got = ask(DriftResult, {"do": "drift", "bundle": version_of(storage, data), "prepared": data})
    assert (got.records, len(got.facts)) == (len(LATE["now"]), len(LATE["facts"]))


def test_past_runs(storage: Storage) -> None:
    rows = everybody()
    runs = [
        past_run(storage, "new", 89, rows),
        past_run(storage, "b", 90, rows),
        past_run(storage, "a", 200, rows),
    ]
    body = {"do": "past", "prepared": storage.prepared(STAFFED), "runs": runs}
    got = ask(PastResult, body)
    assert ([one.id for one in got.runs], got.waiting) == (["a", "b"], 1)
    clients = records_today(Prepared.model_validate_json(json.dumps(body["prepared"])))
    for one, days in zip(got.runs, (200, 90), strict=True):
        start = TODAY - timedelta(days=days)
        left = clients.filter(pl.col(HAPPENED) > start, pl.col(HAPPENED) <= start + timedelta(days=90)).height
        assert (one.left, one.high, one.expected) == (left, 0, pytest.approx(0.2 * one.scored))
        assert left > 0
    # The copy is older than today, and nobody knows what happened since
    for table in body["prepared"]["tables"]:
        table["copies"][0]["taken"] = str(TODAY - timedelta(days=30))
    assert ask(PastResult, body).waiting == 2


def test_a_forecast_and_what_may_be_missing(storage: Storage) -> None:
    rows = everybody()
    months = [{"as_of": "2026-01-01", "rows": 40, "expected": 5.0, "left": 6}]

    def forecast(rows: pl.DataFrame, **changed: Any) -> Any:
        data_map = {**STAFFED["map"], **changed}
        return ask(
            ForecastResult,
            {"do": "forecast", "map": data_map, "run": past_run(storage, "run", 0, rows), "dates": months},
        )

    got = forecast(rows)
    assert (got.missing, len(got.months), got.records) == (None, 4, rows.filter(pl.col("money") > 0).height)
    assert got.total == rows["money"].sum()
    assert forecast(rows, money=None).missing == "money"
    assert forecast(rows, outcome=LATE["map"]["outcome"]).missing == "dates"
    assert forecast(rows.drop("within_30")).missing == "windows"
    assert forecast(rows.with_columns(money=pl.lit(None, pl.Float64))).missing == "records"


def test_whether_contact_helped(storage: Storage) -> None:
    rows, prepared = everybody(), storage.prepared(STAFFED)
    ids = rows[RECORD].to_list()
    contacts = [
        {"id": f"a{i}", "record_id": record, "at": TODAY - timedelta(days=days), "kind": kind}
        for i, (record, days, kind) in enumerate(
            [(ids[0], 190, "Call"), (ids[1], 190, "Review"), (ids[2], 10, "Call"), ("nobody", 190, "Call")]
        )
    ]
    # Another question's runs are no use here
    runs = [past_run(storage, "a", 200, rows), past_run(storage, "b", 195, rows, horizon=30)]
    got = ask(ImpactResult, {"do": "impact", "prepared": prepared, "runs": runs, "contacts": contacts})
    assert got.all.answer == "too_early"
    used = got.not_used
    assert (used.early, used.not_scored) == (1, 1)
    assert got.all.contacts + used.already_left == 2 and got.all.contacts == len(got.compared) > 0
    assert sum(kind.contacts for kind in got.kinds) == got.all.contacts
    assert got.money > 0


def test_what_cannot_be_asked(storage: Storage) -> None:
    with pytest.raises(CannotDoError, match="yes or no"):
        run(
            json.loads(json.dumps({"do": "past", "prepared": storage.prepared(LATE), "runs": []})),
            lambda _: None,
        )
    with pytest.raises(CannotDoError, match="does not know how"):
        run({"do": "delete"}, lambda _: None)
