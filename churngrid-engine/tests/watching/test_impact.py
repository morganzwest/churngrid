"""Did it work? (FR-145, FR-146)"""

import time
from datetime import date, timedelta

import numpy as np
import polars as pl
import pytest

from churngrid_engine.facts import HAPPENED, RECORD
from churngrid_engine.watching.impact import Contact, Pair, Run, compare, effect

from .made_up import HORIZON, company

DAY = date(2026, 1, 1)
UNTIL = date(2026, 12, 1)


def on(days: int) -> date:
    return DAY + timedelta(days=days)


def call(record: str, days: int = 10) -> Contact:
    return Contact(f"{record}/{days}", record, on(days), "Call the client")


def tried(
    contacts: list[Contact],
    chances: dict[str, float],
    left: dict[str, date] | None = None,
    since: date = DAY,
    until: date = UNTIL,
    known: dict[str, date] | None = None,
):
    """Everybody's leaving is `known` on the day itself, unless it says otherwise."""
    left = left or {}
    people = pl.DataFrame(
        {
            RECORD: list(chances),
            HAPPENED: [left.get(who) for who in chances],
            "known": [(left | (known or {})).get(who) for who in chances],
        },
        schema_overrides={HAPPENED: pl.Date, "known": pl.Date},
    )
    scores = pl.DataFrame({RECORD: list(chances), "probability": list(chances.values())})
    return compare(contacts, [Run(DAY, lambda: scores)], people, HORIZON, since, until)


CLOSE = {"me": 0.30, "a": 0.31, "b": 0.28, "c": 0.33, "d": 0.36, "far": 0.60}


def test_the_three_closest_are_compared() -> None:
    (pair,), not_used = tried([call("me")], CLOSE)
    assert pair.others == ("a", "b", "c") and not any(not_used.values())
    (few,), _ = tried([call("far"), call("me")], {"me": 0.3, "a": 0.31, "far": 0.6})
    assert few.others == ("a",)


def test_everybody_was_still_there_two_weeks_after() -> None:
    left = {"a": on(24), "b": on(25), "c": on(24 + HORIZON), "d": on(25 + HORIZON)}
    (pair,), _ = tried([call("me")], CLOSE, left)
    assert (pair.others, pair.others_left) == (("b", "c", "d"), (True, True, False))
    assert tried([call("me")], CLOSE, {"me": on(24)})[1]["already_left"] == 1


def test_whoever_is_contacted_later_stays_in_the_comparison() -> None:
    (pair,), _ = (
        tried([call("me"), call("a", 25), call("b", 24), call("c", 10 - HORIZON)], CLOSE)[0][:1],
        None,
    )
    assert pair.contact.record == "me" and pair.others == ("a", "c", "d")


def test_contacts_that_cannot_be_used() -> None:
    assert tried([call("me")], CLOSE, until=on(10 + 14 + HORIZON))[1]["early"] == 0
    assert tried([call("me")], CLOSE, until=on(9 + 14 + HORIZON))[1]["early"] == 1
    _, not_used = tried([call("me"), call("me", 9 + HORIZON), call("me", 10 + HORIZON)], CLOSE)
    # The last one is far enough from the first, but no run is recent enough
    assert (not_used["repeated"], not_used["not_scored"]) == (1, 1)
    assert tried([call("me")], CLOSE, since=on(24))[1]["no_copy"] == 0
    assert tried([call("me")], CLOSE, since=on(25))[1]["no_copy"] == 1
    # Without a score, the copies are not the reason
    assert tried([call("me", -1)], CLOSE, since=on(25))[1]["not_scored"] == 1
    assert tried([call("me", 45)], CLOSE)[1]["not_scored"] == 0
    assert tried([call("me", 46)], CLOSE)[1]["not_scored"] == 1
    assert tried([call("me", -1)], CLOSE)[1]["not_scored"] == 1
    assert tried([call("nobody")], CLOSE)[1]["not_scored"] == 1
    assert tried([call("far")], CLOSE)[1]["alone"] == 1


def test_what_is_gone_from_the_data_is_not_compared() -> None:
    scores = pl.DataFrame({RECORD: ["me", "a", "b"], "probability": [0.3, 0.3, 0.3]})
    nobody = {HAPPENED: pl.lit(None, pl.Date), "known": pl.lit(None, pl.Date)}
    people = pl.DataFrame({RECORD: ["me", "b"]}).with_columns(**nobody)
    contacts = [call("me"), call("a", 40)]
    (pair,), not_used = compare(contacts, [Run(DAY, lambda: scores)], people, HORIZON, DAY, UNTIL)
    assert pair.others == ("b",) and not_used["gone_from_data"] == 1


def test_whoever_had_given_notice_is_on_neither_side() -> None:
    going = dict.fromkeys(["a", "b", "far"], on(60))
    # On the day both sides are followed from, or a day later
    notice = {"a": on(24), "b": on(25), "far": on(24)}
    (pair,), not_used = tried([call("me"), call("far")], CLOSE, going, known=notice)
    assert pair.others == ("b", "c", "d") and not_used["leaving"] == 1


def test_a_mailing_to_nearly_everybody_is_compared_in_seconds() -> None:
    chances = {f"r{i:05}": 0.2 for i in range(20_000)}
    started = time.perf_counter()
    found, not_used = tried([call(who) for who in list(chances)[:-3]], chances)
    assert len(found) == 19_997 and set(found[0].others) == set(list(chances)[-3:])
    assert not any(not_used.values()) and time.perf_counter() - started < 20


def pairs(many: int, left: int, similar_left: int, chance: float = 0.2) -> list[Pair]:
    return [
        Pair(call(f"me{i}"), chance, i < left, (f"a{i}",), (0.2,), (i < similar_left,)) for i in range(many)
    ]


def test_the_four_answers() -> None:
    assert effect([]) | {"answer": "too_early", "contacts": 0} == effect([])
    assert effect(pairs(29, 0, 29))["answer"] == "too_early"
    assert effect(pairs(100, 0, 9))["answer"] == "too_early"
    assert effect(pairs(100, 0, 10))["answer"] == "more_staying"
    assert effect(pairs(100, 10, 0))["answer"] == "more_leaving"
    assert effect(pairs(100, 12, 14))["answer"] == "no_clear_difference"


def test_ten_who_left_are_enough_however_they_add_up() -> None:
    assert effect(pairs(49, 0, 10))["answer"] != "too_early"
    assert effect(pairs(31, 1, 9))["answer"] != "too_early"
    assert effect(pairs(31, 1, 8))["answer"] == "too_early"


def test_a_share_is_never_more_than_everybody() -> None:
    got = effect(pairs(1, 0, 1, chance=0.3))
    assert (got["similar"], got["difference"], got["high"]) == (1, 1, 1)


def test_a_similar_one_who_was_certain_to_stay() -> None:
    never = [Pair(call(f"me{i}"), 0.0, False, (f"a{i}",), (0.0,), (False,)) for i in range(40)]
    assert effect(never)["similar"] == 0


def test_the_numbers() -> None:
    got = effect(pairs(100, 10, 20))
    assert (got["contacts"], got["left"]) == (100, 10)
    assert (got["contacted"], got["similar"], got["difference"]) == pytest.approx((0.1, 0.2, 0.1))
    wide = 1.959964 * np.sqrt((0.1 * 0.9 + 0.2 * 0.8) / 100 + 2 / 100**2)
    assert (got["low"], got["high"]) == pytest.approx((0.1 - wide, 0.1 + wide))
    # The similar ones had a slightly smaller chance to begin with
    assert effect(pairs(100, 10, 20, chance=0.24))["similar"] == pytest.approx(0.24)


def test_one_record_beside_many_contacts_is_still_one_record() -> None:
    many = pairs(100, 10, 30)
    same = [
        Pair(p.contact, p.chance, p.left, ("a", "b", "c"), (0.2,) * 3, (True, False, False)) for p in many
    ]
    assert effect(many)["answer"] == "more_staying"
    assert effect(same)["answer"] == "no_clear_difference"


def answers(seeds: range, **about) -> list[dict]:
    found = []
    for seed in seeds:
        made = company(seed, **about)
        found.append(
            effect(compare(made.contacts, made.runs, made.records, HORIZON, made.since, made.until)[0])
        )
    return found


@pytest.mark.parametrize("whim", [0.0, 1.0])
def test_nothing_is_found_where_nothing_is(whim: float) -> None:
    """Even when people call the riskiest first."""
    found = answers(range(150), whim=whim)
    assert sum(each["answer"] == "more_staying" for each in found) <= 0.05 * len(found)
    assert sum(each["answer"] == "more_leaving" for each in found) <= 0.08 * len(found)
    assert sum(each["low"] <= 0 <= each["high"] for each in found) >= 0.92 * len(found)
    assert abs(np.mean([each["difference"] for each in found])) < 0.01


@pytest.mark.parametrize(("copied", "since"), [(1, 0), (30, 0), (7, 180)])
def test_notice_given_early_does_not_look_like_help(copied: int, since: int) -> None:
    """Nobody calls a client who has already given notice, and every one of those leaves. With a copy a month,
    the data says so later than people knew, and when the first copies are gone it cannot say."""
    found = answers(range(40), clients=800, calls=30, notice=0.6, copied=copied, since=since)
    assert sum(each["answer"] == "more_staying" for each in found) <= 0.1 * len(found)


def test_many_kinds_give_an_answer_by_luck_no_more_often_than_one() -> None:
    one, of_five = effect(pairs(100, 10, 23)), effect(pairs(100, 10, 23), answers=5)
    assert (one["answer"], of_five["answer"]) == ("more_staying", "no_clear_difference")
    assert (one["high"] - one["low"]) * 2.576 / 1.96 == pytest.approx(
        of_five["high"] - of_five["low"], abs=1e-4
    )


def test_a_strong_effect_is_found_in_most() -> None:
    found = answers(range(30), helps=0.7, whim=1.0, clients=800, calls=30)
    assert sum(each["answer"] == "more_staying" for each in found) > 0.7 * len(found)
