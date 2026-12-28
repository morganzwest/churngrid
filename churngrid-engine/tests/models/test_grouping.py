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


def test_a_rare_value_does_not_make_the_others_look_bad() -> None:
    """Few in a group can be ranked well by luck, and then the many beside them look worse than they are."""
    alarms = 0
    for seed in range(60):
        r = np.random.default_rng(seed)
        chance = 1 / (1 + np.exp(0.5 - r.normal(0, 1.5, 600)))
        rare = {f"rare_{i}": (r.random(600) < 0.06).astype(float) for i in range(12)}
        rows = pl.DataFrame({RECORD: np.arange(600).astype(str), OUTCOME: r.random(600) < chance, **rare})
        alarms += bool(standing_out(looked(rows, chance, [fact(key, key, "yes_no") for key in rare])))
    assert alarms <= 3


def test_nor_is_what_a_version_has_learned() -> None:
    """Trained on companies in which who leaves has nothing to do with any group."""
    alarms = 0
    for seed in range(20):
        past = one_window(history(300, 0.03, seed))
        r, who = np.random.default_rng(seed), past.rows[RECORD].unique().sort()
        drawn = {
            "sector": r.choice(SECTORS, len(who)),
            "direct_debit": (r.random(len(who)) < 0.6).astype(float),
        }
        rows = past.rows.drop(*drawn).join(
            pl.DataFrame({RECORD: who, **drawn}), on=RECORD, maintain_order="left"
        )
        said = train(
            dataclasses.replace(past, rows=rows), ["logistic_regression"], seed, DATASET, quiet
        ).shown
        alarms += bool(standing_out([g for g in said["by_group"] if g["fact"] in drawn]))
        assert said["by_group"]
    assert alarms <= 2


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
        found.append(("sector", "Law", "harder_to_tell") in standing_out(looked(rows, chance))[:1])
    assert sum(found) >= 11


def test_what_is_wrong_for_everybody_is_not_about_a_group() -> None:
    for seed in range(8):
        rows, chance = firm(seed, 1500)
        assert not standing_out(looked(rows, chance / 3))
        # Nor are chances that hardly differ from one another, or that differ far too much
        for spread in (0.1, 3):
            said = 1 / (1 + 13 * ((1 / chance - 1) / 13) ** spread)
            found = {f for each in looked(rows, said) for f in each["findings"]}
            assert not {"more_left", "fewer_left"} & found
        # And a sector that leaves more often is not one that is ranked less well
        retail = np.where(rows["sector"] == "Retail", 0.3, 0.05)
        y = np.random.default_rng(seed).random(len(retail)) < retail
        assert not standing_out(looked(rows.with_columns(pl.Series(OUTCOME, y)), retail, (SECTOR,)))


def test_a_real_difference_that_is_small_is_no_finding() -> None:
    """With so many records that luck explains neither."""
    r = np.random.default_rng(2)
    law, chance = r.random(60_000) < 0.3, r.uniform(0.05, 0.55, 60_000)
    rows = pl.DataFrame({RECORD: np.arange(60_000).astype(str), "sector": np.where(law, "Law", "Care")})

    def found(times: float, mixed: float, everybody: float = 1) -> list[tuple]:
        left = rows.with_columns(pl.Series(OUTCOME, r.random(60_000) < chance * np.where(law, times, 1)))
        said = np.where(law & (r.random(60_000) < mixed), chance[law].mean(), chance) * everybody
        return standing_out(looked(left, said, (SECTOR,)))

    assert not found(1.2, 0) and not found(0.78, 0) and not found(1, 0.4)
    # More than a quarter off, but nearly all of it is off for everybody
    assert not found(1.1, 0, 0.6)
    # Off beside the others, but what it said came true
    assert not found(1.6, 0, 1.5)
    assert found(1.6, 0)[0][:3] == ("sector", "Law", "more_left")
    assert ("sector", "Law", "harder_to_tell") in found(1, 0.8)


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


def test_ten_are_the_fewest_that_say_anything() -> None:
    def one(records: int, left: int, chance: float) -> list[dict]:
        """Beside a hundred others, of whom half left."""
        ids = [f"C-{i}" for i in range(records + 100)]
        y = [i < left for i in range(records)] + [i % 2 == 0 for i in range(100)]
        sector = ["Care"] * records + ["Law"] * 100
        rows = pl.DataFrame({RECORD: ids, OUTCOME: y, "sector": sector})
        said = np.array([chance] * records + [0.5] * 100)
        train = pl.concat([rows, rows.with_columns(pl.col(RECORD) + "-too")])
        return [each for each in by_group((SECTOR,), train, rows, said) if each["value"] == "Care"]

    assert not one(9, 4, 0.5)
    assert [each["records"] for each in one(10, 4, 0.5)] == [10]
    assert not one(40, 9, 0.2)[0]["enough"]
    assert one(40, 10, 0.2)[0]["enough"] and one(40, 9, 0.3)[0]["enough"]
    # It put every client who left first in one group, and none in the other
    y = np.array([True, False] * 20)
    right = np.where(np.arange(40) < 20, np.where(y, 0.9, 0.1), np.where(y, 0.1, 0.9))
    rows = pl.DataFrame(
        {RECORD: [f"C-{i}" for i in range(40)], OUTCOME: y, "sector": ["Care"] * 20 + ["Law"] * 20}
    )
    care, law = looked(rows, right, (SECTOR,))
    assert (care["ranking"], care["others"], law["ranking"], law["others"]) == (1, 0, 0, 1)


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
    # Of 6.8 and 4
    assert (care["expected"], law["expected"]) == (7, 4)
    assert (care["found"], law["found"]) == (2, 0)
    assert (care["ranking"], care["others"], law["others"]) == pytest.approx((0.5, 0.5, 0.5))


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


def test_the_groups_are_decided_on_the_training_months() -> None:
    train, _ = firm(5, 600)
    test = train.with_columns(pl.col("fee") * 3, pl.lit("New").alias("sector"), pl.col("tenure") + 60)
    names = {(g.fact.key, g.value, g.low, g.high) for groups in groups_of(ALL, train, test) for g in groups}
    known = {(g.fact.key, g.value, g.low, g.high) for groups in groups_of(ALL, train, train) for g in groups}
    # Nobody is in a sector that it has never seen, nor new any more, and the fee has no other limits
    assert names <= known and not {"sector", "tenure"} & {name[0] for name in names}
    # Nobody's fee was known in training, so there are no sizes
    blank = train.with_columns(pl.lit(None, pl.Float64).alias("fee"))
    half = train.with_columns(pl.when(pl.col("direct_debit") == 1).then("fee").alias("fee"))
    assert "fee" not in {groups[0].fact.key for groups in groups_of(ALL, blank, half)}


def test_no_more_facts_and_values_than_anybody_reads() -> None:
    r = np.random.default_rng(1)
    many = {f"many_{i}": r.choice([f"v{j}" for j in range(14)], 2000) for i in range(15)}
    rows = pl.DataFrame({RECORD: np.arange(2000).astype(str), "fee": r.random(2000), **many})
    kinds = groups_of([*(fact(key, key, "category") for key in many), FEE], rows, rows)
    assert len(kinds) == 12 and kinds[0][0].fact == FEE
    assert {len(groups) for groups in kinds[1:]} == {10}


def test_certain_and_right_about_everybody() -> None:
    rows, _ = firm(6)
    assert not standing_out(looked(rows, rows[OUTCOME].to_numpy().astype(float)))


def test_the_order_of_the_rows_means_nothing() -> None:
    rows, chance = firm(6)
    mixed = np.random.default_rng(1).permutation(rows.height)
    one, other = looked(rows, chance), looked(rows[mixed], chance[mixed])
    for each, again in zip(one, other, strict=True):
        rounded = [
            {key: v if key != "ranking" and key != "others" else None for key, v in g.items()}
            for g in (each, again)
        ]
        assert rounded[0] == rounded[1]
        assert (again["ranking"], again["others"]) == pytest.approx((each["ranking"], each["others"]))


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
