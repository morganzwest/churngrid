"""The jobs of kind `watch`, as the app asks for them."""

import json
from datetime import date, timedelta
from typing import Any

import polars as pl
import pytest
from churngrid_contract.models import (
    DriftResult,
    ForecastResult,
    ImpactResult,
    MonthResult,
    PastResult,
    Prepared,
)
from churngrid_service.errors import CannotDoError
from conftest import Storage
from golden import LATE, STAFFED, frame
from models.stored import version_of

from churngrid_engine.facts import HAPPENED, RECORD
from churngrid_engine.prepare import records_today
from churngrid_engine.watching.jobs import _known, run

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


def test_a_month(storage: Storage) -> None:
    body = {"do": "month", "prepared": storage.prepared(STAFFED), "first": "2026-01-01", "last": "2026-01-31"}
    got = ask(MonthResult, body)
    clients = records_today(Prepared.model_validate_json(json.dumps(body["prepared"])))
    gone = clients.filter(pl.col(HAPPENED).is_between(date(2026, 1, 1), date(2026, 1, 31)))
    assert got.left.records == gone.height == len(got.who) > 0
    assert got.before.records + got.joined.records == got.after.records + got.left.records
    assert {who.record_id: who.name for who in got.who} == dict(gone.select(RECORD, "name").iter_rows())
    # The copy has to be from after the last day, which was not over when it was taken
    ask(MonthResult, {**body, "first": TODAY - timedelta(days=9), "last": TODAY - timedelta(days=1)})
    with pytest.raises(CannotDoError, match="before the month was over"):
        ask(MonthResult, {**body, "first": TODAY - timedelta(days=9), "last": TODAY})


def test_a_forecast_and_what_may_be_missing(storage: Storage) -> None:
    rows = everybody()
    dates = [{"as_of": "2026-01-01", "rows": 40, "expected": 5.0, "left": 6}]
    windows = [{"days": 30, "dates": dates}, {"days": 90, "dates": dates}]

    def forecast(rows: pl.DataFrame, **changed: Any) -> Any:
        data_map = {**STAFFED["map"], **changed}
        return ask(
            ForecastResult,
            {"do": "forecast", "map": data_map, "run": past_run(storage, "run", 0, rows), "windows": windows},
        )

    got = forecast(rows)
    assert (got.missing, len(got.months), got.records) == (None, 4, rows.filter(pl.col("money") > 0).height)
    assert got.total == rows["money"].sum()
    assert forecast(rows, money=None).missing == "money"
    assert forecast(rows, outcome=LATE["map"]["outcome"]).missing == "dates"
    assert forecast(rows.drop("within_30")).missing == "windows"
    assert forecast(rows.with_columns(money=pl.lit(None, pl.Float64))).missing == "records"


def copied_before(storage: Storage, days: int, but: str = "") -> dict[str, Any]:
    """The company with an older copy, in which nobody `but` one had a day of leaving."""
    prepared, now = storage.prepared(STAFFED), frame(STAFFED["tables"][0])
    column = STAFFED["map"]["outcome"]["column"]
    kept = pl.when(pl.col(STAFFED["map"]["id"]) == but).then(column).alias(column)
    parts = storage.copy(f"older{days}", now.with_columns(kept), STAFFED["map"]["id"])
    main = next(each for each in prepared["tables"] if each["table"] == STAFFED["map"]["main"])
    main["copies"].insert(0, {"taken": str(TODAY - timedelta(days=days)), "parts": parts})
    return prepared


def test_whether_contact_helped(storage: Storage) -> None:
    rows, prepared = everybody(), copied_before(storage, 300)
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
    assert (
        got.all.contacts + used.already_left + used.leaving == 2 and got.all.contacts == len(got.compared) > 0
    )
    assert sum(kind.contacts for kind in got.kinds) == got.all.contacts
    assert got.money > 0
    # With today's copy alone, nobody can say who was known to be leaving
    alone = {"do": "impact", "prepared": storage.prepared(STAFFED), "runs": runs, "contacts": contacts}
    got = ask(ImpactResult, alone)
    assert got.all.answer == "too_early" and (got.all.contacts, got.not_used.no_copy) == (0, 3)


def test_each_of_two_kinds_has_a_wider_range(storage: Storage, monkeypatch: pytest.MonkeyPatch) -> None:
    rows, prepared = everybody(), copied_before(storage, 300)
    contacts = [
        {"id": record, "record_id": record, "at": TODAY - timedelta(days=190), "kind": kind}
        for record, kind in zip(rows[RECORD][:36], ["A", "B"] * 18, strict=True)
    ]
    body = {"do": "impact", "prepared": prepared, "contacts": contacts}
    body["runs"] = [past_run(storage, "a", 200, rows)]

    def wide(enough: int) -> list[float]:
        monkeypatch.setattr("churngrid_engine.watching.jobs.CONTACTS", enough)
        kinds = sorted(ask(ImpactResult, body).kinds, key=lambda each: each.kind)
        return [each.high - each.low for each in kinds]

    # When both have enough contacts for an answer, and when neither has
    both, neither = wide(1), wide(1000)
    assert len(both) == 2 and all(a > b * 1.05 for a, b in zip(both, neither, strict=True))


def test_since_when_somebody_is_known_to_leave(storage: Storage) -> None:
    now, column = frame(STAFFED["tables"][0]), STAFFED["map"]["outcome"]["column"]
    some = now.filter(pl.col(column).is_not_null())[STAFFED["map"]["id"]][0]
    prepared = copied_before(storage, 50, but=some)
    found = dict(_known(Prepared.model_validate_json(json.dumps(prepared))).iter_rows())
    assert found.pop(some) == TODAY - timedelta(days=50)
    # The others at any time after that copy
    assert len(found) > 5 and set(found.values()) == {TODAY - timedelta(days=49)}


def test_what_cannot_be_asked(storage: Storage) -> None:
    with pytest.raises(CannotDoError, match="the day of each outcome"):
        run(
            json.loads(json.dumps({"do": "past", "prepared": storage.prepared(LATE), "runs": []})),
            lambda _: None,
        )
    with pytest.raises(CannotDoError, match="is being updated"):
        run({"do": "delete"}, lambda _: None)
