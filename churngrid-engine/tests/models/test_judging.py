import numpy as np
import polars as pl
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from sklearn.metrics import average_precision_score, roc_auc_score

from churngrid_engine.facts import OUTCOME, RECORD
from churngrid_engine.models.judging import (
    detail,
    in_tenth,
    judged,
    listed,
    many_alike,
    quality,
    ranking,
    simple_rule,
)

from .made_up import FACTS, fact

lists = st.lists(st.tuples(st.integers(0, 6), st.booleans()), min_size=2, max_size=60).filter(
    lambda rows: len({yes for _, yes in rows}) == 2
)


@settings(max_examples=100, deadline=None)
@given(lists)
def test_agrees_with_another_library(rows: list[tuple[int, bool]]) -> None:
    scores, y = np.array([s / 7 for s, _ in rows]), np.array([yes for _, yes in rows])
    assert ranking(scores, y) == pytest.approx(roc_auc_score(y, scores))
    assert listed(scores, y).average_precision() == pytest.approx(average_precision_score(y, scores))


@settings(max_examples=50, deadline=None)
@given(lists, st.randoms())
def test_the_order_of_the_rows_means_nothing(rows: list[tuple[int, bool]], random) -> None:
    mixed = random.sample(rows, len(rows))
    one, other = (
        listed(np.array([s for s, _ in each]), np.array([yes for _, yes in each])) for each in (rows, mixed)
    )
    assert [one.after(n) for n in range(len(rows) + 1)] == [other.after(n) for n in range(len(rows) + 1)]


def test_counts_by_hand() -> None:
    y = np.array([True, False, True, False, False, False, False, False, False, True] * 2)
    chance = np.linspace(0.95, 0.0, 20)
    rows = pl.DataFrame({RECORD: [f"C-{i // 2}" for i in range(20)], OUTCOME: y})
    said = judged("boosted_trees", chance, rows)
    assert said["tenth"] == {"rows": 2, "found": 1, "by_chance": 1, "records": 1, "yes_records": 1}
    assert (said["yes"], said["records"], said["yes_records"]) == (6, 10, 6)
    assert said["quality"] == "too_few"
    more = detail(chance, y)
    assert more["lines"][49] == {"at": 50, "rows": 10, "found": 3}
    assert more["curve"][2] == {"rows": 3, "found": 2.0, "chance": pytest.approx(0.85)}
    assert sum(group["rows"] for group in more["groups"]) == 20
    said = [group["said"] for group in more["groups"]]
    assert said == sorted(said)


@pytest.mark.parametrize(
    ("rank", "yes", "no", "word"),
    [
        (0.95, 9, 500, "too_few"),
        (0.80, 60, 500, "good"),
        (0.79, 60, 500, "useful"),
        (0.679, 60, 500, "weak"),
        (0.579, 600, 5000, "guessing"),
        # High enough for "weak", but so few left that luck alone could do it
        (0.72, 10, 60, "guessing"),
        (0.3, 60, 500, "guessing"),
    ],
)
def test_quality_in_words(rank: float, yes: int, no: int, word: str) -> None:
    assert quality(rank, yes, yes, no) == word


def test_finds_the_best_single_column_and_puts_unknown_last() -> None:
    y = [True] * 10 + [False] * 30
    rows = pl.DataFrame(
        {
            RECORD: [f"C-{i}" for i in range(40)],
            OUTCOME: y,
            "tickets": [None, *range(9, 0, -1), *([0.0] * 30)],
            "late": [1.0] * 40,
            "fee": [float(i % 7) for i in range(40)],
            "direct_debit": [1.0] * 40,
            "sector": ["Care"] * 40,
        },
        strict=False,
    )
    rule = simple_rule(FACTS, rows, rows, np.array(y, dtype=float))
    assert (rule["fact"], rule["highest_first"], rule["found"]) == ("tickets", True, 4)
    assert rule["curve"][-1] == {"rows": 40, "found": 10.0}
    assert simple_rule([fact("sector", "Sector", "category")], rows.head(9), rows, np.zeros(40)) is None


def test_the_simple_rule_is_chosen_without_the_test() -> None:
    def rows(tickets: list[float], late: list[float]) -> pl.DataFrame:
        ids = [f"C-{i}" for i in range(40)]
        return pl.DataFrame({RECORD: ids, OUTCOME: y, "tickets": tickets, "late": late})

    y, right, wrong = [True] * 10 + [False] * 30, [1.0] * 10 + [0.0] * 30, [float(i % 2) for i in range(40)]
    facts = [each for each in FACTS if each.key in ("tickets", "late")]
    rule = simple_rule(facts, rows(right, wrong), rows(wrong, right), np.array(y, dtype=float))
    assert rule["fact"] == "tickets" and not rule["as_good"]


def test_those_with_the_same_chance_share_what_happened() -> None:
    """Whatever order the rows are in."""
    y = np.arange(500) < 50
    for order in (np.arange(500), np.arange(500)[::-1]):
        assert {round(each["happened"], 9) for each in detail(np.full(500, 0.1), y[order])["groups"]} == {0.1}


def test_one_record_on_many_dates_is_not_many_records() -> None:
    rows = pl.DataFrame({RECORD: ["a"] * 24 + ["b", "c"]})
    assert many_alike(rows) == pytest.approx(26**2 / (24**2 + 2))
    assert many_alike(rows.unique()) == 3


def test_a_place_in_the_riskiest_tenth_is_shared() -> None:
    got = in_tenth(np.array([0.9, 0.5, 0.5, 0.5, 0.5] + [0.1] * 15))
    assert got.tolist() == [1, 0.25, 0.25, 0.25, 0.25] + [0] * 15
