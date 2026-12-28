"""Revenue to expect (FR-143, FR-144)."""

from datetime import date, timedelta

import numpy as np
import polars as pl
import pytest
from models.made_up import DATASET, quiet

from churngrid_engine.facts import HAPPENED, RECORD
from churngrid_engine.models.bundles import Version
from churngrid_engine.models.scoring import results
from churngrid_engine.models.training import train
from churngrid_engine.watching.forecast import Month, forecast, gone_by, missed_by

from .future import TODAY, cut_off


def scores(money: list[float | None], owner: list[str | None], **within: list[float]) -> pl.DataFrame:
    ids = [f"C{i}" for i in range(len(money))]
    return pl.DataFrame(
        {RECORD: ids, "money": money, "owner": owner, **within}, schema_overrides={"money": pl.Float64}
    )


def test_chances_between_windows() -> None:
    chances = {30: np.array([0.1, 0.0]), 90: np.array([0.271, 1.0])}
    assert gone_by(30, chances)[0] == pytest.approx(0.1)
    assert gone_by(90, chances)[0] == pytest.approx(0.271)
    # The same risk each month from the first to the last
    assert gone_by(60, chances)[0] == pytest.approx(0.19)
    assert 0 < gone_by(60, chances)[1] < 1
    days = [gone_by(day, chances) for day in range(1, 91)]
    assert (np.diff(days, axis=0) >= 0).all()


def test_the_sums() -> None:
    rows = scores(
        [100, 300, None, 0], ["A", "B", "B", None], within_30=[0.5, 0.1, 0.9, 0.9], within_90=[0.5, 0.2, 1, 1]
    )
    got = forecast(rows, [30, 90], {})
    assert (got["total"], got["records"], got["no_money"], got["miss"]) == (400, 2, 2, 0.1)
    assert [month["month"] for month in got["months"]] == [0, 1, 2, 3]
    now, first, *_, last = got["months"]
    assert now == {"month": 0, "expected": 400, "low": 400, "high": 400, "lost": 0, "leaving": 0}
    assert (first["lost"], first["expected"], first["leaving"]) == pytest.approx((80, 320, 0.6))
    wide = 1.28 * np.sqrt(100**2 * 0.25 + 300**2 * 0.09 + (0.1 * 80) ** 2)
    assert (first["low"], first["high"]) == pytest.approx((320 - wide, 400))
    assert last["lost"] == pytest.approx(110)
    assert [(each[RECORD], each["loss"]) for each in got["movers"]] == [
        ("C1", pytest.approx(60)),
        ("C0", pytest.approx(50)),
    ]
    assert [(each["owner"], each["records"]) for each in got["owners"]] == [("B", 1), ("A", 1)]
    assert forecast(rows.with_columns(owner=pl.lit(None, pl.String)), [30, 90], {})["owners"] == []


def test_one_very_large_record_stays_or_leaves() -> None:
    small = [100.0] * 7
    within = {"within_30": [0.1] * 7 + [0.4], "within_90": [0.2] * 7 + [0.5]}
    # 300 of 1,000 is just enough, whoever else is there
    got = forecast(scores([*small, 300.0], [None] * 8, **within), [30, 90], {})
    others = forecast(
        scores(small, [None] * 7, **{name: chances[:7] for name, chances in within.items()}), [30, 90], {}
    )["months"][-1]
    assert got["large"] == {
        RECORD: "C7",
        "money": 300,
        "chance": pytest.approx(0.5),
        "others": {name: pytest.approx(others[name]) for name in ("expected", "low", "high")},
        "second": None,
    }
    # Weighed by its chance, both together are what the forecast says
    assert got["months"][-1]["expected"] == pytest.approx(others["expected"] + 0.5 * 300)
    assert forecast(scores([*small, 299.0], [None] * 8, **within), [30, 90], {})["large"] is None
    alone = forecast(scores([5.0], [None], within_30=[0.4]), [30], {})["large"]
    assert alone is not None and alone["others"] == {"expected": 0, "low": 0, "high": 0}
    # Two that pay the same: the first by its ID is the large one, and the other is named as well
    two = forecast(scores([450.0, 450.0, 100.0], [None] * 3, within_30=[0.4] * 3), [30], {})["large"]
    assert two is not None and (two[RECORD], two["second"]) == ("C0", "C1")


def months(*pairs: tuple[float, int]) -> list[Month]:
    return [Month(date(2026, 1, 1) + timedelta(days=30 * at), e, left) for at, (e, left) in enumerate(pairs)]


def test_past_misses_beyond_luck() -> None:
    least = (0.1, pytest.approx(0.128))
    assert missed_by([], 30) == missed_by(months((2.0, 9)), 30) == least
    # As far out as luck alone would be
    assert missed_by(months((100.0, 110), (100.0, 90)), 30) == least
    out = [(100.0, 150), (100.0, 50)]
    # Two months of their own, and one window seen from two days
    assert missed_by(months(*out), 30) == pytest.approx((0.49, 0.49 * 1.886), abs=0.01)
    assert missed_by(months(*out), 180)[1] > 0.49 * 2.5
    # Two months far apart are still only two
    far = months(out[0], (0, 0), (0, 0), (0, 0), out[1])
    assert missed_by(far, 30) == missed_by(months(*out), 30)


def test_an_early_month_has_the_miss_of_a_short_window() -> None:
    rows = scores([100.0] * 2000, [None] * 2000, within_30=[0.1] * 2000, within_90=[0.3] * 2000)
    calm, wild = months(*[(200.0, 200)] * 4), months(*[(200.0, 300), (200.0, 100)] * 2)
    now, first, second, _ = forecast(rows, [30, 90], {30: wild, 90: calm})["months"]
    assert first["expected"] - first["low"] > 2 * (second["expected"] - second["low"]) > 0
    assert now["low"] == now["high"]


@pytest.mark.parametrize(("swing", "lasts"), [(0.0, 0.0), (0.2, 0.0), (0.4, 0.0), (0.4, 0.8)])
def test_the_range_holds_the_truth_eight_times_in_ten(swing: float, lasts: float) -> None:
    """The risk of everybody swings from month to month, and nobody knows how. A bad month may last."""
    held = [stayed_inside(np.random.default_rng(seed), swing, lasts) for seed in range(250)]
    assert 0.75 < np.mean(held) < 0.95
    # For each of the six months, and not only taken together
    assert np.mean(held, axis=0).min() > 0.71


def stayed_inside(r: np.random.Generator, swing: float, lasts: float) -> list[bool]:
    """24 months of a made-up company, what a version that knows the risk of each client apart from the
    swings would have expected in the last tests, and whether the next six months fell inside the range."""
    clients, past = 400, 24
    mood = [r.normal() * swing]
    for _ in range(past + 5):
        mood.append(lasts * mood[-1] + r.normal() * swing * np.sqrt(1 - lasts**2))
    risk = np.clip(np.exp(np.log(0.022) + r.normal(0, 0.8, clients)), 0, 0.5)
    left = r.random((clients, past + 6)) < np.clip(risk[:, None] * np.exp(mood), 0, 0.9)

    def expected(seen: int, months: int) -> np.ndarray:
        """From the usual pace in the months seen so far."""
        pace = left[:, :seen].sum() / (risk.sum() * seen)
        return 1 - (1 - np.clip(risk * pace, 0, 0.9)) ** months

    tested, now = {}, {}
    for months in (1, 2, 3, 6):
        dates = range(past - months + 1)[-6:]
        said = float(expected(dates[0], months).sum())
        tested[30 * months] = [
            Month(TODAY - timedelta(days=30 * (past - at)), said, int(left[:, at : at + months].any(1).sum()))
            for at in dates
        ]
        now[f"within_{30 * months}"] = list(expected(past, months))
    money = np.exp(r.normal(6, 0.7, clients))
    got = forecast(scores(list(money), [None] * clients, **now), list(tested), tested)["months"][1:]
    real = [money[~left[:, past : past + ahead].any(1)].sum() for ahead in range(1, 7)]
    return [month["low"] <= stayed <= month["high"] for month, stayed in zip(got, real, strict=True)]


def test_the_whole_way_from_history_to_the_range() -> None:
    """Versions that really learned from a made-up company, and what that company did next."""
    held = []
    for seed in range(8):
        past, today, after = cut_off(300, seed)
        made = train(past, ["logistic_regression"], 1, DATASET, quiet)
        people = today.rows.select(
            RECORD, name=RECORD, owner=pl.lit(None, pl.String), money="fee", term=pl.lit(None, pl.Float64)
        )
        table, _ = results(Version(made.manifest, made.windows), today, people)
        tested = {
            window["days"]: [
                Month(date.fromisoformat(str(m["as_of"])), m["expected"], m["left"]) for m in window["dates"]
            ]
            for window in made.shown["windows"]
        }
        for month in forecast(table, list(made.windows), tested)["months"][1:]:
            day = TODAY + timedelta(days=30 * month["month"])
            stayed = after.filter(pl.col(HAPPENED).is_null() | (pl.col(HAPPENED) > day))
            real = people.join(stayed, on=RECORD, how="semi")["money"].sum()
            held.append(month["low"] <= real <= month["high"])
    assert np.mean(held) >= 0.7
