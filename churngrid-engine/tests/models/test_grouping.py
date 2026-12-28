"""For whom a version is less good (FR-172)."""

import dataclasses

import numpy as np
import polars as pl
import pytest

from churngrid_engine.facts import OUTCOME, RECORD
from churngrid_engine.models.grouping import by_group, groups_of
from churngrid_engine.models.training import train

from .made_up import DATASET, FACTS, SECTORS, fact, history, one_window, quiet

SECTOR, DEBIT = FACTS[4], FACTS[3]
FEE = FACTS[2].model_copy(update={"column": "fee"})
TENURE = fact("tenure", "Months since the start", unit="months")
OTHERS = tuple(fact(f"other_{many}", f"Other {many}", "category") for many in (3, 5, 9))
ALL = (*OTHERS, SECTOR, DEBIT, FEE, TENURE)


def firm(
    seed: int, records: int = 600, dates: int = 6, level: float = -4.0
) -> tuple[pl.DataFrame, np.ndarray]:
    """A test, and chances that are right for everybody. Each record has a risk of its own, leaves once, and
    is in the test for every date before. A row is a "yes" if its record leaves within three months."""
    r = np.random.default_rng(seed)
    facts = {each.key: r.choice([f"v{i}" for i in range(int(each.key[-1]))], records) for each in OTHERS}
    facts |= {"sector": r.choice(SECTORS, records), "direct_debit": (r.random(records) < 0.6).astype(float)}
    facts |= {"fee": np.exp(r.normal(6, 0.6, records)), "tenure": r.gamma(2, 15, records)}
    risk = 1 / (1 + np.exp(-(level + r.normal(0, 1.2, records) + 0.6 * (facts["sector"] == "Retail"))))
    leaves = r.geometric(risk) - 1
    chance = 1 - (1 - risk) ** 3
    rows = []
    for date in range(dates):
        still = leaves >= date
        rows.append(
            pl.DataFrame({RECORD: np.arange(records), OUTCOME: leaves < date + 3, "chance": chance, **facts})
            .with_columns(pl.col("tenure") + date, pl.col(RECORD).cast(pl.String))
            .filter(pl.Series(still))
        )
    made = pl.concat(rows)
    return made, made["chance"].to_numpy()


def looked(rows: pl.DataFrame, chance: np.ndarray, facts=ALL) -> list[dict]:
    return by_group(facts, rows, rows, chance)


def standing_out(groups: list[dict]) -> list[tuple]:
    out = sorted((each for each in groups if each["place"]), key=lambda each: each["place"])
    return [(each["fact"], each["value"], *each["findings"]) for each in out]


def test_luck_is_hardly_ever_a_finding() -> None:
    """Chances that are right for everybody. At most one firm in 20 may have a group that stands out."""
    alarms = sum(bool(standing_out(looked(*firm(seed, 300 + 300 * (seed % 3))))) for seed in range(150))
    assert alarms <= 7


@pytest.mark.parametrize(("off", "finding"), [(2.5, "more_left"), (0.25, "fewer_left")])
def test_finds_the_sector_whose_chances_do_not_come_true(off: float, finding: str) -> None:
    found = []
    for seed in range(12):
        rows, chance = firm(seed, 1500)
        # It says less, or more, than what is right
        said = np.where(rows["sector"] == "Law", 1 - (1 - chance) ** (1 / off), chance)
        found.append(standing_out(looked(rows, said))[:1])
    assert found.count([("sector", "Law", finding)]) >= 11


def test_finds_the_sector_in_which_it_cannot_tell_who_leaves() -> None:
    """The chances are right there on average, and the same for everybody."""
    found = []
    for seed in range(12):
        rows, chance = firm(seed, 2500)
        law = (rows["sector"] == "Law").to_numpy()
        mixed = np.random.default_rng(seed).permutation(chance[law])
        chance = chance.copy()
        chance[law] = mixed
        found.append(("sector", "Law", "harder_to_tell") in standing_out(looked(rows, chance)))
    assert sum(found) >= 11


def test_what_is_wrong_for_everybody_is_not_about_a_group() -> None:
    for seed in range(8):
        rows, chance = firm(seed, 1500)
        assert not standing_out(looked(rows, chance / 3))
        # And a sector that leaves more often is not one that is ranked less well
        retail = np.where(rows["sector"] == "Retail", 0.3, 0.05)
        y = np.random.default_rng(seed).random(len(retail)) < retail
        assert not standing_out(looked(rows.with_columns(pl.Series(OUTCOME, y)), retail, (SECTOR,)))


def test_nobody_left_where_many_should_have() -> None:
    rows, chance = firm(3, 1500)
    calm = rows.with_columns((pl.col(OUTCOME) & (pl.col("sector") != "Care")).alias(OUTCOME))
    care = next(each for each in looked(calm, chance) if each["value"] == "Care")
    assert care["findings"] == ["fewer_left"] and care["place"] == 1
    assert (care["yes"], care["yes_records"], care["ranking"], care["enough"]) == (0, 0, None, True)


def test_too_few_to_tell() -> None:
    rows, chance = firm(4, 100)
    groups = looked(rows, chance)
    assert not standing_out(groups)
    few = [each for each in groups if not each["enough"]]
    assert few and all(each["yes_records"] < 10 for each in few)
    assert all(each["records"] >= 10 for each in groups)


def test_counts_by_hand() -> None:
    y = np.array([True, False, True, False] * 10)
    chance = np.array([0.9] * 4 + [0.2] * 36)
    rows = pl.DataFrame(
        {
            RECORD: [f"C-{i // 2}" for i in range(40)],
            OUTCOME: y,
            "sector": ["Care"] * 20 + ["Law"] * 20,
        }
    )
    care, law = looked(rows, chance, (SECTOR,))
    assert (care["value"], care["rows"], care["records"], care["yes"], care["yes_records"]) == (
        "Care",
        20,
        10,
        10,
        10,
    )
    assert care["expected"] == pytest.approx(6.8) and law["expected"] == pytest.approx(4.0)
    assert (care["found"], law["found"]) == (2, 0)
    assert care["ranking"] == pytest.approx(0.5)


def test_which_groups_there_are() -> None:
    rows, _ = firm(5, 600)
    rows = rows.with_columns(
        pl.when(pl.col("fee") > 900).then(None).otherwise("fee").alias("fee"),
        pl.when(pl.col("sector") == "Law").then(None).otherwise("sector").alias("sector"),
        pl.Series("everybody", ["Same"] * rows.height),
        pl.Series("rare", ["One"] * 5 + ["Many"] * (rows.height - 5)),
    )
    same = tuple(fact(key, key, "category") for key in ("everybody", "rare"))
    count = fact("other_3", "A number that is no size", unit="count")
    kinds = groups_of((*same, count, *ALL), rows, rows)
    names = {groups[0].fact.key: [(g.value, g.low, g.high) for g in groups] for groups in kinds}
    # Time and size come first. One value for everybody, or for a handful, makes no groups
    assert list(names) == ["fee", "tenure", "other_3", "other_5", "other_9", "sector", "direct_debit"]
    assert names["tenure"] == [(None, None, 12), (None, 12, 36), (None, 36, None)]
    (_, _, low), (_, low_too, high), (_, high_too, _), unknown = names["fee"]
    assert low == low_too < high == high_too and unknown == (None, None, None)
    # Nobody's own fee
    assert low == float(f"{low:.1e}")
    assert set(names["sector"]) == {(v, None, None) for v in ("Building", "Care", "Retail", None)}
    assert names["direct_debit"] == [("Yes", None, None), ("No", None, None)]
    # Everybody is in one group of each fact and no more
    for groups in kinds:
        assert (np.sum([g.here for g in groups], axis=0) == 1).all()


def test_the_order_of_the_rows_means_nothing() -> None:
    rows, chance = firm(6)
    mixed = np.random.default_rng(1).permutation(rows.height)
    one, other = looked(rows, chance), looked(rows[mixed], chance[mixed])
    for each, again in zip(one, other, strict=True):
        assert {**again, "expected": 0, "ranking": 0} == {**each, "expected": 0, "ranking": 0}
        assert again["expected"] == pytest.approx(each["expected"])


def test_a_version_says_for_whom_it_is_less_good() -> None:
    """In one sector they begin to leave for a reason that no fact knows, after it has learned."""
    past = one_window(history(1200, 0.02, 11))
    late = pl.col("as_of") >= past.rows["as_of"].unique().sort()[-7]
    soon = pl.Series(np.random.default_rng(1).random(past.rows.height) < 0.2)
    changed = past.rows.with_columns(
        (pl.col(OUTCOME) | (late & soon & (pl.col("sector") == "Law"))).alias(OUTCOME)
    )
    said = train(dataclasses.replace(past, rows=changed), ["logistic_regression"], 1, DATASET, quiet).shown
    assert standing_out(said["by_group"])[0][:3] == ("sector", "Law", "more_left")


def test_no_groups_for_a_version_that_is_no_use_to_anybody() -> None:
    made = train(one_window(history(300, 0.02, 201, strength=0)), ["logistic_regression"], 1, DATASET, quiet)
    assert made.shown["by_group"] == []
