import dataclasses
import json
from datetime import date

import numpy as np
import polars as pl
import pytest
from churngrid_contract.models import TrainResult
from churngrid_service.errors import CannotDoError
from hypothesis import given, settings
from hypothesis import strategies as st

from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD, History
from churngrid_engine.models.bundles import fingerprint, written
from churngrid_engine.models.learning import PASSES, sides
from churngrid_engine.models.methods import LEAF_ROWS, METHODS
from churngrid_engine.models.splitting import Split, split
from churngrid_engine.models.training import Trained, _can_learn, train
from churngrid_engine.prepare import reference_days

from .made_up import DATASET, FACTS, TODAY, asked, history, one_window, quiet


def print_of(made: Trained) -> str:
    return fingerprint(written(made.manifest, made.windows))


# ---------- the split (FR-69)


@pytest.mark.parametrize("horizon", [30, 90, 180])
def test_tests_on_later_months_with_a_gap(horizon: int) -> None:
    made = history(300, horizon=horizon)
    parts = split(made.rows, horizon, dated=True)
    first, last = parts.months
    assert parts.test[AS_OF].min() == first and parts.test[AS_OF].max() == last == made.rows[AS_OF].max()
    settled = parts.train[AS_OF].dt.offset_by(f"{horizon}d")
    assert settled.max() <= first
    # Nothing that happened during the test was known to those that taught
    assert parts.train.filter(pl.col(OUTCOME))[HAPPENED].max() <= first
    assert parts.train.height + parts.gap + parts.test.height == made.rows.height
    assert parts.gap > 0 or horizon == 30


@pytest.mark.parametrize(("horizon", "taught"), [(30, 17), (60, 16), (90, 15), (180, 13)])
def test_most_days_are_left_to_learn_from(horizon: int, taught: int) -> None:
    days = pl.Series(reference_days(20_500), dtype=pl.Int32).cast(pl.Date)
    people = pl.DataFrame({RECORD: [f"R{i}" for i in range(30)], OUTCOME: [True] * 30})
    parts = split(people.join(pl.DataFrame({AS_OF: days}), how="cross"), horizon, dated=True)
    assert (parts.train[AS_OF].n_unique(), parts.test[AS_OF].n_unique()) == (taught, 6)


def test_uses_more_months_when_few_left_but_never_over_half() -> None:
    few, many = (
        split(history(records, 0.005).rows, 90, True).test[AS_OF].n_unique() for records in (30, 3000)
    )
    assert (few, many) == (12, 6)


@pytest.mark.parametrize("undated", [True, False])
def test_splits_at_random_by_record_without_enough_dates(undated: bool) -> None:
    rows = history(400, dates=24 if undated else 5).rows
    parts = split(rows, 90, dated=not undated)
    assert parts.few_dates == (not undated)
    assert parts.months is None and parts.gap == 0
    assert not set(parts.train[RECORD]) & set(parts.test[RECORD])
    assert 0.2 < parts.test[RECORD].n_unique() / rows[RECORD].n_unique() < 0.3


# ---------- the passes (FR-72)


@settings(max_examples=50, deadline=None)
@given(st.lists(st.tuples(st.integers(0, 30), st.booleans()), min_size=1, max_size=120), st.text(max_size=5))
def test_a_record_is_always_on_one_side(rows: list[tuple[int, bool]], salt: str) -> None:
    frame = pl.DataFrame({RECORD: [f"C-{i}" for i, _ in rows], OUTCOME: [yes for _, yes in rows]})
    side = frame.with_columns(pl.Series("side", sides(frame, PASSES, salt)))
    assert side.group_by(RECORD).agg(pl.col("side").n_unique())["side"].max() == 1
    # Dealt out like cards, so that both kinds are in every group
    for _, group in side.group_by(pl.col(OUTCOME).any().over(RECORD)):
        dealt = group.unique(RECORD).group_by("side").len()["len"].to_list()
        assert max(dealt) - min(dealt + [0] * (PASSES - len(dealt))) <= 1


def test_no_method_is_asked_about_a_record_that_taught_it(past: History, monkeypatch) -> None:
    import churngrid_engine.models.learning as learning

    class Spy:
        def __init__(self, x: np.ndarray) -> None:
            self.taught = set(x[:, 0])

        def raw(self, x: np.ndarray) -> np.ndarray:
            seen.append((self.taught, set(x[:, 0])))
            return x[:, 0]

    seen: list[tuple[set[float], set[float]]] = []
    numbers = past.rows[RECORD].rank("dense").to_numpy().astype(float)
    monkeypatch.setattr(learning, "encode", lambda *_: numbers[:, None])
    monkeypatch.setattr(learning, "fit", lambda _, x, *__: Spy(x))
    learning.learn("logistic_regression", past.facts, past.rows, 1, lambda _: None)
    assert len(seen) == PASSES
    for taught, others in seen:
        assert not taught & others and taught | others == set(numbers)


# ---------- what comes out


def test_finds_what_makes_them_leave(trained: dict[str, Trained]) -> None:
    for method, made in trained.items():
        shown = made.shown
        assert shown["methods"][0]["quality"] in ("weak", "useful"), method
        assert shown["methods"][0]["tenth"]["found"] > 1.5 * shown["methods"][0]["tenth"]["by_chance"]
        drives = {each["fact"]: each["points"] for each in shown["drives"]}
        assert next(iter(drives)) == "tickets" and drives["fee"] < drives["tickets"] / 2


@pytest.mark.parametrize("seed", range(6))
def test_random_outcomes_are_no_better_than_guessing(seed: int) -> None:
    made = one_window(history(150 + 150 * (seed % 3), 0.02, 200 + seed, strength=0))
    made = train(made, list(METHODS), 1, DATASET, quiet)
    assert {each["quality"] for each in made.shown["methods"]} <= {"guessing", "too_few"}
    # And never better than sorting by one column
    assert made.shown["rule"]["as_good"]


def test_chances_mean_what_they_say() -> None:
    made = train(one_window(history(2000, 0.02, 5)), ["boosted_trees"], 1, DATASET, quiet)
    gaps = [abs(group["said"] - group["happened"]) for group in made.shown["groups"]]
    assert max(gaps) < 0.05 and np.mean(gaps) < 0.02
    best = made.shown["methods"][0]
    assert best["brier"] < best["brier_average"]


@pytest.mark.parametrize("method", METHODS)
def test_same_seed_same_fingerprint(past: History, trained: dict[str, Trained], method: str) -> None:
    again = train(asked(past, method), [method], 3, DATASET, quiet)
    assert print_of(again) == print_of(trained[method])
    assert again.shown == trained[method].shown


def test_another_seed_is_another_version(past: History) -> None:
    versions = [train(one_window(past), ["boosted_trees"], seed, DATASET, quiet) for seed in (3, 4)]
    assert print_of(versions[0]) != print_of(versions[1])


def test_the_best_ranking_wins_and_the_others_stay() -> None:
    said: list[str] = []
    percents: list[int] = []
    made = train(
        history(200), list(METHODS), 3, DATASET, lambda p, text=None: (percents.append(p), said.append(text))
    )
    precision = [each["average_precision"] for each in made.shown["methods"]]
    assert precision == sorted(precision, reverse=True) and len(precision) == 3
    assert made.manifest.method == made.shown["method"] == made.shown["methods"][0]["method"]
    assert "Random forest: pass 2 of 3" in said and "Within 30 days: pass 1 of 3" in said
    assert percents == sorted(percents) and percents[-1] == 99


def test_published_results_come_from_before_the_refit(past: History) -> None:
    """Later months change what is used, and never what an earlier test found."""
    early = train(past, ["logistic_regression"], 3, DATASET, quiet)
    parts = split(past.rows, past.horizon, True)
    # Turning every outcome of the gap round changes the version, but nobody was tested on those rows
    gap = (pl.col(AS_OF) < parts.months[0]) & (pl.col(AS_OF).dt.offset_by("90d") > parts.months[0])
    other = dataclasses.replace(
        past,
        rows=past.rows.with_columns(pl.when(gap).then(~pl.col(OUTCOME)).otherwise(OUTCOME).alias(OUTCOME)),
    )
    late = train(other, ["logistic_regression"], 3, DATASET, quiet)
    assert early.shown["methods"] == late.shown["methods"] and early.shown["curve"] == late.shown["curve"]
    assert print_of(early) != print_of(late)


def test_everything_shown_fits_the_message(trained: dict[str, Trained]) -> None:
    for made in trained.values():
        whole = {**made.shown, "fingerprint": print_of(made), "sizes": {"manifest": 1, "model": 1}}
        TrainResult.model_validate_json(json.dumps(whole, default=date.isoformat))


def test_no_leaf_rests_on_a_few_rows(past: History, trained: dict[str, Trained]) -> None:
    for method in ("boosted_trees", "random_forest"):
        main = trained[method].windows[90]
        leaves = main.fitted.booster.predict(
            __import__("xgboost").DMatrix(main._numbers(past.rows)), pred_leaf=True
        )
        fewest = min(np.unique(tree, return_counts=True)[1].min() for tree in leaves.T.astype(int))
        # Each tree saw a part of the rows, so all of them together can only be more
        assert fewest >= LEAF_ROWS


def test_says_what_is_missing_when_nobody_left() -> None:
    made = history(200)
    nobody = dataclasses.replace(made, rows=made.rows.with_columns(pl.lit(False).alias(OUTCOME)))
    with pytest.raises(CannotDoError, match="too few known outcomes to learn from"):
        train(nobody, ["boosted_trees"], 1, DATASET, quiet)


def alone(key: str, values: np.ndarray, y: np.ndarray, facts=None) -> dict:
    """What is shown when one fact is all there is to learn from, a record on each row."""
    kind = pl.String if values.dtype.kind in "UO" else pl.Float64
    rows = pl.DataFrame(
        {
            RECORD: [f"DEMO-{i}" for i in range(len(y))],
            AS_OF: [TODAY] * len(y),
            key: pl.Series(values.tolist(), dtype=kind),
            OUTCOME: y,
        }
    )
    facts = tuple(each for each in FACTS if each.key == key)
    made = History(facts=facts, rows=rows, horizon=90, today=TODAY, dated=False)
    return train(made, ["logistic_regression", "boosted_trees"], 1, DATASET, quiet).shown


def test_numbers_close_together_and_far_from_zero_still_count() -> None:
    """Such as the year somebody joined."""
    r = np.random.default_rng(1)
    years = r.integers(2015, 2025, 3000).astype(float)
    shown = alone("fee", years, r.random(3000) < np.where(years >= 2023, 0.5, 0.02))
    assert shown["methods"][0]["quality"] == "good"
    (fee,) = shown["facts"]
    assert (fee["low"], fee["high"]) == (2015, 2024)


def test_one_value_of_a_category_can_be_the_simple_rule() -> None:
    r = np.random.default_rng(1)
    sector = r.choice(np.array(["Care", "Retail", "Law", "Building"]), 3000)
    shown = alone("sector", sector, r.random(3000) < np.where(sector == "Retail", 0.3, 0.02))
    rule = shown["rule"]
    assert (rule["fact"], rule["value"], rule["highest_first"]) == ("sector", "Retail", True)
    # It is the whole truth here, so no version can be better
    assert rule["as_good"]


def test_a_better_version_than_the_simple_rule() -> None:
    made = one_window(history(1500, strength=1.5))
    assert not train(made, ["logistic_regression"], 1, DATASET, quiet).shown["rule"]["as_good"]


def test_nothing_to_learn_from() -> None:
    with pytest.raises(CannotDoError, match="No fact is known"):
        alone("fee", np.full(400, 7.0), np.arange(400) % 4 == 0)


def test_nobody_left_lately_is_too_few_to_judge() -> None:
    made = one_window(history(400, 0.05))
    dates = made.rows[AS_OF].unique().sort()
    first = dates[len(dates) // 2 - 1]
    calm = made.rows.with_columns((pl.col(OUTCOME) & (pl.col(AS_OF) < first)).alias(OUTCOME))
    shown = train(dataclasses.replace(made, rows=calm), list(METHODS), 1, DATASET, quiet).shown
    assert {each["quality"] for each in shown["methods"]} == {"too_few"}
    assert shown["low_confidence"] and shown["yes_records"] > 100


def test_a_history_too_short_for_the_question() -> None:
    made = history(400, 0.05, horizon=180, dates=7)
    with pytest.raises(CannotDoError, match="too short"):
        train(made, ["logistic_regression"], 1, DATASET, quiet)


def test_low_confidence_under_a_hundred_who_left(trained: dict[str, Trained]) -> None:
    assert not trained["boosted_trees"].shown["low_confidence"]
    few = train(one_window(history(100, 0.01, 3)), ["logistic_regression"], 1, DATASET, quiet).shown
    assert few["yes_records"] < 100 and few["low_confidence"]


# ---------- when, as well as whether (FR-141, FR-142)


@pytest.mark.parametrize(
    ("taught", "tested", "enough"),
    [
        ((30, 30), (10, 10), True),
        ((29, 90), (50, 50), False),
        ((90, 29), (50, 50), False),
        ((90, 90), (9, 50), False),
        ((90, 90), (50, 9), False),
    ],
)
def test_what_a_window_needs(taught: tuple[int, int], tested: tuple[int, int], enough: bool) -> None:
    def rows(left: int, stayed: int) -> pl.DataFrame:
        # Each on two dates, which makes nobody count twice
        ids = [f"C-{i}" for i in range(left + stayed)] * 2
        numbers = [float(i % 5) for i in range(len(ids))]
        return pl.DataFrame({RECORD: ids, "fee": numbers, OUTCOME: ([True] * left + [False] * stayed) * 2})

    fee = tuple(each for each in FACTS if each.key == "fee")
    assert _can_learn(fee, Split(rows(*taught), rows(*tested), 0, (TODAY, TODAY))) == enough


def test_leaves_out_windows_with_too_few() -> None:
    made = train(history(150, 0.004, 8), ["logistic_regression"], 1, DATASET, quiet)
    told = {each["days"]: each for each in made.shown["windows"]}
    assert set(told) == {30, 60, 90, 180}
    assert not told[30]["learned"] and told[30]["dates"] == [] and 30 not in made.windows
    assert set(made.windows) == {days for days, each in told.items() if each["learned"]}


def test_a_window_in_which_everybody_leaves_is_left_out() -> None:
    """The question can be answered, although a longer window has nobody who stayed."""
    made = history(300, 0.3, horizon=30, seed=2)
    soon = made.rows.with_columns(pl.coalesce(HAPPENED, pl.col(AS_OF).dt.offset_by("40d")).alias(HAPPENED))
    soon = soon.with_columns(pl.min_horizontal(HAPPENED, pl.col(AS_OF).dt.offset_by("40d")).alias(HAPPENED))
    made = train(dataclasses.replace(made, rows=soon), ["logistic_regression"], 1, DATASET, quiet)
    assert set(made.windows) == {30}


def test_finds_the_pace_that_they_leave_at(trained: dict[str, Trained]) -> None:
    for each in trained["logistic_regression"].shown["windows"]:
        assert each["learned"]
        assert each["expected"] == pytest.approx(each["left"], rel=0.35)
        assert sum(month["expected"] for month in each["dates"]) == pytest.approx(each["expected"])


def test_other_windows_change_nothing_in_the_main_score(past: History, trained: dict[str, Trained]) -> None:
    made = trained["logistic_regression"]
    without = train(one_window(past), ["logistic_regression"], 3, DATASET, quiet)
    assert set(without.windows) == {90} < set(made.windows) and without.shown["windows"] == []
    one, other = (version.windows[90].explain(past.rows) for version in (without, made))
    assert np.array_equal(one.chance, other.chance) and np.array_equal(one.points, other.points)
    assert without.shown["methods"] == made.shown["methods"]


def test_no_window_uses_what_nobody_can_know_yet(past: History, monkeypatch) -> None:
    import churngrid_engine.models.training as training

    asked: dict[int, date] = {}
    real = training.split

    def spy(rows: pl.DataFrame, days: int, dated: bool):
        asked[days] = rows[AS_OF].max()
        return real(rows, days, dated)

    monkeypatch.setattr(training, "split", spy)
    train(past, ["logistic_regression"], 3, DATASET, quiet)
    for days, latest in asked.items():
        assert latest.toordinal() + days <= TODAY.toordinal()
