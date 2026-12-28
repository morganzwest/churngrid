"""Revenue to expect (FR-143, FR-144)."""

from datetime import timedelta

import numpy as np
import polars as pl
import pytest
from models.made_up import DATASET, quiet

from churngrid_engine.facts import HAPPENED, RECORD
from churngrid_engine.models.bundles import Version
from churngrid_engine.models.scoring import results
from churngrid_engine.models.training import train
from churngrid_engine.watching.forecast import forecast, gone_by, missed_by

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
    got = forecast(rows, [30, 90], [])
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
    assert forecast(rows.with_columns(owner=pl.lit(None, pl.String)), [30, 90], [])["owners"] == []


def test_past_misses_beyond_luck() -> None:
    assert missed_by([]) == missed_by([(2.0, 9)]) == 0.1
    # As far out as luck alone would be
    assert missed_by([(100.0, 110), (100.0, 90)]) == 0.1
    assert missed_by([(100.0, 150), (100.0, 50)]) == pytest.approx(0.49, abs=0.01)


@pytest.mark.parametrize("off", [0.0, 0.1, 0.3])
def test_the_range_holds_the_truth_eight_times_in_ten(off: float) -> None:
    """Each month a version is out by a share that nobody knows, before and after today."""
    r = np.random.default_rng(1)
    held = []
    for _ in range(400):
        money = np.exp(r.normal(6, 0.7, 500))
        within = np.clip(np.exp(r.normal(-2.4, 0.6, 500)), 0, 0.6)
        months = [(40.0, int(r.poisson(40 * max(0, 1 + off * r.normal())))) for _ in range(6)]
        got = forecast(
            scores(list(money), [None] * 500, within_30=list(within), within_90=list(within)),
            [30, 90],
            months,
        )
        left = r.random(500) < within * max(0, 1 + off * r.normal())
        held.append(got["months"][1]["low"] <= money[~left].sum() <= got["months"][1]["high"])
    # Six months say how far out it usually is only roughly
    assert 0.72 < np.mean(held) < 0.93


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
        tested = max(made.shown["windows"], key=lambda window: window["days"] * window["learned"])
        months = [(month["expected"], month["left"]) for month in tested["dates"]]
        for month in forecast(table, list(made.windows), months)["months"][1:]:
            day = TODAY + timedelta(days=30 * month["month"])
            stayed = after.filter(pl.col(HAPPENED).is_null() | (pl.col(HAPPENED) > day))
            real = people.join(stayed, on=RECORD, how="semi")["money"].sum()
            held.append(month["low"] <= real <= month["high"])
    assert np.mean(held) >= 0.7
