"""Everybody's scores and one record's (FR-80 to FR-85, FR-141, FR-142)."""

import dataclasses

import numpy as np
import polars as pl
import pytest
from churngrid_contract.models import MoveItem, ScoreResult
from churngrid_service.errors import CannotDoError
from hypothesis import given
from hypothesis import strategies as st

from churngrid_engine.facts import AS_OF, RECORD, Facts, History
from churngrid_engine.models.bundles import Version
from churngrid_engine.models.methods import METHODS
from churngrid_engine.models.scoring import in_order, one, results
from churngrid_engine.models.training import Trained

chances = st.floats(0, 1)


@given(
    st.sampled_from([30, 60, 90, 180]), chances, st.dictionaries(st.sampled_from([30, 60, 90, 180]), chances)
)
def test_a_longer_window_never_shows_less(horizon: int, main: float, others: dict[int, float]) -> None:
    others.pop(horizon, None)
    got = in_order(horizon, np.array([main]), {days: np.array([p]) for days, p in others.items()})
    assert list(got) == sorted({horizon, *others})
    assert got[horizon][0] == main
    shown = [chance[0] for chance in got.values()]
    assert shown == sorted(shown)


def test_windows_that_are_in_order_stay_as_they_are() -> None:
    got = in_order(90, np.array([0.3]), {30: np.array([0.1]), 180: np.array([0.4])})
    assert [chance[0] for chance in got.values()] == [0.1, 0.3, 0.4]


def version_of(made: Trained) -> Version:
    return Version(made.manifest, made.windows)


def today(past: History) -> Facts:
    return Facts(
        past.facts, past.rows.filter(pl.col(AS_OF) == past.rows[AS_OF].max()).drop("outcome", "happened")
    )


def people(facts: Facts) -> pl.DataFrame:
    """Everybody, with one more who has left already and gets no score."""
    ids = [*facts.rows[RECORD], "gone"]
    return pl.DataFrame(
        {RECORD: ids, "name": [f"Client {i}" for i in ids], "owner": ["Team A"] * len(ids)}
    ).with_columns(money=pl.lit(100.0), term=pl.lit(None, pl.Float64))


@pytest.mark.parametrize("method", METHODS)
def test_one_record_gets_the_score_it_has_in_a_run(
    past: History, trained: dict[str, Trained], method: str
) -> None:
    version, facts = version_of(trained[method]), today(past)
    table, average = results(version, facts, people(facts))
    assert table[RECORD].to_list() == sorted(facts.rows[RECORD])
    keys = [fact.key for fact in facts.facts]
    for row in table.head(40).iter_rows(named=True):
        alone = Facts(facts.facts, facts.rows.filter(pl.col(RECORD) == row[RECORD]))
        got = ScoreResult.model_validate(one(version, alone, []))
        assert got.probability == pytest.approx(row["probability"], abs=1e-6)
        assert got.average == average
        points = {reason.fact: reason.points for reason in got.reasons}
        assert points == pytest.approx({key: row[f"points_{i}"] for i, key in enumerate(keys)}, abs=1e-4)
        # What is on the screen adds up to the score (FR-86)
        assert 100 * average + sum(points.values()) == pytest.approx(100 * got.probability, abs=1e-6)
        assert [abs(r.points) for r in got.reasons] == sorted(
            (abs(r.points) for r in got.reasons), reverse=True
        )
        for days, chance in (got.chances.model_dump(by_alias=True) if got.chances else {}).items():
            assert chance == pytest.approx(row[f"within_{days}"], abs=1e-6)


def test_every_window_is_in_a_run(past: History, trained: dict[str, Trained]) -> None:
    facts = today(past)
    table, _ = results(version_of(trained["logistic_regression"]), facts, people(facts))
    windows = table.select(pl.col("^within_.*$"))
    assert windows.columns == ["within_30", "within_60", "within_90", "within_180"]
    assert table["within_90"].equals(table["probability"], check_names=False)
    steps = np.diff(windows.to_numpy(), axis=1)
    assert steps.min() >= 0 and steps.mean() > 0


def first(past: History, **changed: object) -> Facts:
    facts = today(past)
    return dataclasses.replace(
        facts, rows=facts.rows.head(1).with_columns(**{k: pl.lit(v) for k, v in changed.items()})
    )


def test_what_if_moves_one_fact_and_nothing_else(past: History, trained: dict[str, Trained]) -> None:
    version = version_of(trained["boosted_trees"])
    move = [MoveItem(fact="tickets", value=9.0), MoveItem(fact="sector", value="Retail")]
    moved = one(version, first(past, tickets=0.0, sector="Law"), move)
    assert moved == one(version, first(past, tickets=9.0, sector="Retail"), [])
    assert moved["probability"] > one(version, first(past, tickets=0.0, sector="Law"), [])["probability"]
    unknown = one(version, first(past), [MoveItem(fact="late", value=None)])
    assert {r["fact"]: r["value"] for r in unknown["reasons"]}["late"] is None


@pytest.mark.parametrize(
    ("fact", "value"), [("no", 1.0), ("tickets", "many"), ("sector", 3.0), ("direct_debit", 2.0)]
)
def test_a_move_that_makes_no_sense_is_refused(
    past: History, trained: dict[str, Trained], fact, value
) -> None:
    with pytest.raises(CannotDoError):
        one(version_of(trained["boosted_trees"]), first(past), [MoveItem(fact=fact, value=value)])


def test_warns_about_what_it_never_saw(past: History, trained: dict[str, Trained]) -> None:
    version = version_of(trained["boosted_trees"])
    highest = past.rows["tickets"].max()

    def warned(**changed: object) -> list[str]:
        return [warning["field"] for warning in one(version, first(past, **changed), [])["warnings"]]

    assert warned(tickets=float(highest), sector="Law") == []
    assert warned(tickets=highest * 1.7, sector="Shipping") == ["tickets", "sector"]


def test_facts_of_another_recipe_are_refused(past: History, trained: dict[str, Trained]) -> None:
    version = version_of(trained["boosted_trees"])
    fewer = Facts(past.facts[1:], today(past).rows.head(1))
    with pytest.raises(CannotDoError, match="data map and recipe"):
        one(version, fewer, [])
    older = Version(version.manifest.model_copy(update={"prepare": 0}), version.windows)
    with pytest.raises(CannotDoError, match="older way"):
        one(older, first(past), [])
