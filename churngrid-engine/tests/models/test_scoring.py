"""Everybody's scores and one record's (FR-80 to FR-85, FR-141, FR-142)."""

import dataclasses
import math

import numpy as np
import polars as pl
import pytest
from churngrid_contract.models import MoveItem, ScoreResult
from churngrid_service.errors import CannotDoError
from hypothesis import given
from hypothesis import strategies as st

from churngrid_engine.facts import AS_OF, OUTCOME, RECORD, Facts, History
from churngrid_engine.models.bundles import Version
from churngrid_engine.models.methods import METHODS
from churngrid_engine.models.scoring import in_order, one, results
from churngrid_engine.models.shapes import not_above
from churngrid_engine.models.training import Trained, train

from .made_up import DATASET, FACTS, TODAY, quiet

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
    table, start = results(version, facts, people(facts))
    assert table[RECORD].to_list() == sorted(facts.rows[RECORD])
    keys = [fact.key for fact in facts.facts]
    for row in table.head(40).iter_rows(named=True):
        alone = Facts(facts.facts, facts.rows.filter(pl.col(RECORD) == row[RECORD]))
        got = ScoreResult.model_validate(one(version, alone, []))
        assert got.probability == pytest.approx(row["probability"], abs=1e-6)
        assert got.starting_point == start
        points = {reason.fact: reason.points for reason in got.reasons}
        assert points == pytest.approx({key: row[f"points_{i}"] for i, key in enumerate(keys)}, abs=1e-4)
        # What is on the screen adds up to the score (FR-86)
        assert 100 * start + sum(points.values()) == pytest.approx(100 * got.probability, abs=1e-6)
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


def test_the_same_fact_cannot_be_moved_twice(past: History, trained: dict[str, Trained]) -> None:
    move = [MoveItem(fact="tickets", value=1.0), MoveItem(fact="tickets", value=2.0)]
    with pytest.raises(CannotDoError, match="twice"):
        one(version_of(trained["boosted_trees"]), first(past), move)


def test_reasons_that_pull_against_each_other() -> None:
    """Either can be more than 100 points, and together they are still the chance."""
    r = np.random.default_rng(3)
    a = r.normal(size=6000)
    b = 0.95 * a + 0.31 * r.normal(size=6000)
    rows = pl.DataFrame(
        {
            RECORD: [f"DEMO-{i}" for i in range(6000)],
            AS_OF: [TODAY] * 6000,
            "tickets": a,
            "late": b,
            OUTCOME: r.random(6000) < 1 / (1 + np.exp(-(5 * a - 5 * b - 2))),
        }
    )
    facts = tuple(each for each in FACTS if each.key in ("tickets", "late"))
    made = train(
        History(facts=facts, rows=rows, horizon=90, today=TODAY, dated=False),
        ["logistic_regression"],
        1,
        DATASET,
        quiet,
    )
    said = [
        ScoreResult.model_validate(one(version_of(made), Facts(facts, rows[int(i)].drop(OUTCOME)), []))
        for i in np.argsort(-np.abs(a))[:20]
    ]
    assert max(abs(reason.points) for each in said for reason in each.reasons) > 100
    for each in said:
        whole = 100 * each.starting_point + sum(reason.points for reason in each.reasons)
        assert whole == pytest.approx(100 * each.probability, abs=1e-6)


def test_a_number_beyond_all_sense_is_only_far_away(past: History, trained: dict[str, Trained]) -> None:
    for made in trained.values():
        huge = one(version_of(made), first(past, tickets=1e300), [])
        assert huge["probability"] == one(version_of(made), first(past, tickets=1e6), [])["probability"]
        assert "tickets" in [warning["field"] for warning in huge["warnings"]]


@pytest.mark.parametrize(
    ("fact", "value"), [("no", 1.0), ("tickets", "many"), ("sector", 3.0), ("direct_debit", 2.0)]
)
def test_a_move_that_makes_no_sense_is_refused(
    past: History, trained: dict[str, Trained], fact, value
) -> None:
    with pytest.raises(CannotDoError):
        one(version_of(trained["boosted_trees"]), first(past), [MoveItem(fact=fact, value=value)])


def test_the_highest_is_nobodys_own_number() -> None:
    given = [37, 90_000, 0.004, -37, 0, 1.7e308, 5e-324]
    assert [not_above(value) for value in given[:5]] == pytest.approx([40, 100_000, 0.005, -30, 0])
    assert all(value <= not_above(value) < math.inf for value in given)
    # A tenth is not quite a tenth to a computer
    tenths = [digit * 10.0**size for digit in range(1, 10) for size in range(-6, 7)]
    assert all(not_above(value) > value for value in tenths)


def test_warns_about_what_it_never_saw(past: History, trained: dict[str, Trained]) -> None:
    version = version_of(trained["boosted_trees"])
    # What a version keeps is the next round number up
    highest = not_above(past.rows["tickets"].max())
    assert highest > past.rows["tickets"].max()

    def warned(**changed: object) -> list[str]:
        return [warning["field"] for warning in one(version, first(past, **changed), [])["warnings"]]

    assert warned(tickets=float(highest), sector="Law") == []
    assert warned(tickets=highest * 1.4) == [] and warned(tickets=highest * 1.6) == ["tickets"]
    assert warned(tickets=highest * 1.7, sector="Shipping") == ["tickets", "sector"]


def test_a_run_with_nobody_starts_where_the_others_do(past: History, trained: dict[str, Trained]) -> None:
    facts = today(past)
    nobody = dataclasses.replace(facts, rows=facts.rows.head(0))
    for made in trained.values():
        table, start = results(version_of(made), nobody, people(facts))
        assert table.is_empty() and start == results(version_of(made), facts, people(facts))[1]


def test_facts_of_another_recipe_are_refused(past: History, trained: dict[str, Trained]) -> None:
    version = version_of(trained["boosted_trees"])
    fewer = Facts(past.facts[1:], today(past).rows.head(1))
    with pytest.raises(CannotDoError, match="data map and recipe"):
        one(version, fewer, [])
    older = Version(version.manifest.model_copy(update={"prepare": 0}), version.windows)
    with pytest.raises(CannotDoError, match="older way"):
        one(older, first(past), [])
