"""Is the data good enough? (T4.1, FR-64 to FR-68) Every stop says what "Leave it out" would switch off, and
leaving it out puts it right."""

import random
import re
from collections.abc import Mapping
from dataclasses import replace
from datetime import date, timedelta
from typing import Any

import numpy as np
import pytest
from firm import BILLS, CALLS, CLIENTS, DETAILS, STEPS, Row, asked, data_map, recipe
from golden import CASES
from golden import asked as golden

from churngrid_engine.prepare import Asked, gather, history
from churngrid_engine.prepare.checking import check, ranked, stops

TODAY = date(2026, 12, 1)
LONG_AGO = date(2020, 1, 1)


def client(i: int, gone: bool, **more: Any) -> Row:
    chance = random.Random(i)  # noqa: S311
    return {
        "id": f"R{i:04}",
        "name": f"Firm {i}",
        "ref": f"DEMO-{i:04}",
        "sector": chance.choice(["Law", "Health", "Technology"]),
        "staff": chance.randint(1, 90),
        "since": LONG_AGO,
        "months": 12,
        "fee": chance.randint(100, 900),
        "renews": chance.choice([True, False]),
        "reason": None,
        "left": date(2026, 2, 1) + timedelta(days=chance.randint(0, 200)) if gone else None,
        **more,
    }


def firm(size: int = 200, left: int = 120, **change: Any) -> Asked:
    """`left` of them left. `change` is tables, or a function that gives a client another value."""
    each = change.pop("each", lambda i, gone: {})
    clients = [client(i, i < left, **each(i, i < left)) for i in range(size)]
    tables: Mapping[str, Any] = {
        CLIENTS: clients,
        BILLS: [],
        DETAILS: [],
        CALLS: [],
        **change.pop("tables", {}),
    }
    return asked(TODAY, {table: [(TODAY, rows)] for table, rows in tables.items()}, **change)


def lines(given: Asked, horizon: int = 90) -> dict[str, dict[str, Any]]:
    ready = gather(given)
    return {line["code"]: line for line in check(ready, history(ready, horizon))}


def used(outcome: Any = None, **changed: str) -> Any:
    more = {"outcome": outcome} if outcome else {}
    return data_map(
        **more, columns=[{"name": c.name, "use": changed.get(c.name, c.use)} for c in data_map().columns]
    )


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_the_same_as_the_prototype(case: dict[str, Any]) -> None:
    found = lines(golden(case), case["horizon"])
    wanted = {line["key"]: line for line in case["checks"]}
    for code, key in (
        ("records", "records"),
        ("outcomes", "outcomes"),
        ("dated", "dates"),
        ("balance", "balance"),
    ):
        assert found[code]["level"] == wanted[key]["level"], code
    for code in ("records", "outcomes"):
        assert found[code]["found"] == int(re.sub(r"\D.*", "", wanted[code]["title"]))
    assert f"{100 * found['balance']['share']:.1f}%" in wanted["balance"]["title"]
    assert "no_leak" in found
    assert ("others" in found) == ("others" in wanted)


@pytest.mark.parametrize(
    ("size", "left", "records", "outcomes"),
    [
        (99, 30, "stop", "warn"),
        (100, 29, "ok", "stop"),
        (100, 30, "ok", "warn"),
        (150, 99, "ok", "warn"),
        (150, 100, "ok", "ok"),
    ],
)
def test_the_limits(size: int, left: int, records: str, outcomes: str) -> None:
    found = lines(firm(size, left))
    assert (found["records"]["level"], found["records"]["found"]) == (records, size)
    assert (found["outcomes"]["level"], found["outcomes"]["found"]) == (outcomes, left)
    assert found["outcomes"]["needed"] == (30 if left < 30 else 100)
    assert stops(list(found.values())) == ("stop" in (records, outcomes))


def test_somebody_has_to_have_stayed() -> None:
    line = lines(firm(200, 171))["others"]
    assert line == {"code": "others", "level": "stop", "found": 29, "needed": 30}
    assert "others" not in lines(firm(200, 170))


def test_records_that_were_left_out_are_said() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": "left"}
    found = lines(firm(map=used(renews="role", outcome=outcome)))
    assert found["no_day"] == {"code": "no_day", "level": "warn", "found": 80}


def test_records_that_the_newest_copy_lacks_are_said() -> None:
    """Whoever was removed on leaving is not there to learn from."""
    given = firm()
    rows = [client(i, i < 120) for i in range(200)]
    older = asked(TODAY, {CLIENTS: [(date(2026, 6, 1), rows), (TODAY, rows[:190])]})
    tables = {**given.tables, CLIENTS: older.tables[CLIENTS]}
    assert lines(replace(given, tables=tables))["gone"] == {"code": "gone", "level": "warn", "found": 10}


def test_a_table_that_stopped_is_said() -> None:
    days = [date(2026, 1, 1) + timedelta(days=7 * n) for n in range(20)]
    line = lines(firm(tables={BILLS: [{"ref": "DEMO-0150", "sent": day} for day in days]}))["stopped"]
    assert (line["label"], line["last"], line["level"]) == ("Bills", "2026-05-14", "warn")
    assert line["leave_out"] == {"kind": "table", "id": BILLS}


def test_mostly_yes_is_a_warning_and_no_stop() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": None}
    given = firm(each=lambda i, gone: {"renews": i % 3 > 0}, map=used(renews="role", outcome=outcome))
    found = lines(given)
    assert (found["balance"]["level"], round(found["balance"]["share"], 2)) == ("warn", 0.67)
    assert found["dated"]["level"] == "warn"


def test_nobody_to_learn_from() -> None:
    found = lines(firm(0, 0, tables={CLIENTS: [client(1, False, since=TODAY)]}))
    assert (found["records"]["found"], found["outcomes"]["found"], found["balance"]["share"]) == (0, 0, 0)


# Both kinds of leak (FR-67)


def leaked(given: Asked) -> dict[str, Any]:
    (line,) = (line for code, line in lines(given).items() if code.startswith("leak"))
    return line


def test_a_column_that_is_filled_in_afterwards() -> None:
    def reason(i: int, gone: bool) -> Row:
        return {"reason": "Price" if gone and i % 10 else None}

    line = leaked(firm(each=reason, map=used(reason="use")))
    assert line == {
        "code": "leak_filled",
        "level": "stop",
        "label": "Reason",
        "yes": 0.9,
        "rest": 0.0,
        "leave_out": {"kind": "column", "id": "reason"},
    }
    assert "no_leak" in lines(firm(each=reason, map=used(reason="after")))


def test_a_column_that_follows_from_the_outcome() -> None:
    def fee(i: int, gone: bool) -> Row:
        return {"fee": 0 if gone else 100 + i}

    line = leaked(firm(each=fee))
    assert (line["code"], line["level"], line["label"]) == ("leak_value", "stop", "Fee")
    assert (line["yes"], line["rest"]) == (1, 0)
    assert line["leave_out"] == {"kind": "column", "id": "fee"}
    # What is worked out from it goes with it
    assert "no_leak" in lines(firm(each=fee, map=used(fee="overwritten")))


def test_a_category_that_follows_from_the_outcome() -> None:
    line = leaked(firm(each=lambda i, gone: {"sector": "Past" if gone else "Law"}))
    assert (line["code"], line["leave_out"]["id"]) == ("leak_value", "sector")


def test_names_do_not_look_like_a_leak() -> None:
    """Each value belongs to one record, and so tells its outcome by chance."""
    assert "no_leak" in lines(firm(each=lambda i, gone: {"sector": f"Firm {i}"}))


def detail(i: int, **more: Any) -> Row:
    return {
        "ref": f"DEMO-{i:04}",
        "tier": "Gold" if i % 2 else "Silver",
        "sites": i % 7,
        "debit": True,
        **more,
    }


def calls(i: int) -> list[Row]:
    return [{"firm": f"Firm {i}", "on": TODAY - timedelta(days=30 * n), "minutes": 5} for n in range(30)]


def without(table: str) -> Any:
    return recipe([{**s, "on": not (s["kind"] == "join" and s["table"] == table)} for s in STEPS])


def test_a_table_with_only_the_current_clients() -> None:
    tables = {DETAILS: [detail(i) for i in range(110, 200)]}
    line = leaked(firm(tables=tables))
    assert line == {
        "code": "leak_covers",
        "level": "stop",
        "label": "Details",
        "yes": pytest.approx(10 / 120),
        "rest": 1.0,
        "leave_out": {"kind": "table", "id": DETAILS},
    }
    assert "no_leak" in lines(firm(tables=tables, recipe=without(DETAILS)))


def test_names_that_were_approved_only_for_current_clients() -> None:
    links = {f"Firm {i}": f"R{i:04}" for i in range(120, 200)}
    line = leaked(firm(links=links, tables={CALLS: [row for i in range(200) for row in calls(i)]}))
    assert (line["code"], line["leave_out"]) == ("leak_covers", {"kind": "table", "id": CALLS})


def test_a_detail_that_only_former_clients_have() -> None:
    rows = [detail(i, tier="Gold" if i < 120 else None) for i in range(200)]
    line = leaked(firm(tables={DETAILS: rows}))
    (step,) = (s for s in recipe().steps if s.kind == "lookup" and s.column == "tier")
    assert (line["code"], line["label"]) == ("leak_filled", "Tier")
    assert line["leave_out"] == {"kind": "step", "id": step.id}
    off = recipe([{**s, "on": s.get("column") != "tier"} for s in STEPS])
    assert "no_leak" in lines(firm(tables={DETAILS: rows}, recipe=off))


def test_a_fair_difference_is_no_leak() -> None:
    """Something may well be more frequent among those who left. That is what there is to learn."""
    rows = [detail(i) for i in range(200) if i >= 120 or i % 10 < 8]

    def fee(i: int, gone: bool) -> Row:
        return {"fee": client(i, gone)["fee"] + (0 if gone else 200)}

    assert "no_leak" in lines(firm(each=fee, tables={DETAILS: rows}))


def test_a_larger_difference_is_a_warning() -> None:
    rows = [detail(i) for i in range(200) if i >= 120 or i % 10 < 6]
    line = leaked(firm(tables={DETAILS: rows}))
    assert (line["code"], line["level"], line["yes"], line["rest"]) == ("leak_covers", "warn", 0.6, 1)


def bills(i: int) -> list[Row]:
    days = (TODAY - timedelta(days=30 * n) for n in range(30))
    return [{"ref": f"DEMO-{i:04}", "sent": d, "due": d, "paid": d, "amount": 5} for d in days]


def test_a_table_that_lost_the_rows_of_those_who_left() -> None:
    """Without a word they would count as "none", and nothing says "gone" as clearly as that."""
    kept = [row for i in range(100, 200) for row in bills(i)]
    line = leaked(firm(tables={BILLS: kept}))
    assert (line["code"], line["leave_out"]) == ("leak_covers", {"kind": "table", "id": BILLS})
    assert (line["yes"], line["rest"]) == (pytest.approx(20 / 120), 1)


def test_rows_that_mostly_those_who_left_have_may_be_the_reason() -> None:
    complaints = [{"ref": f"DEMO-{i:04}", "sent": date(2025, 1 + i % 12, 1)} for i in range(100)]
    complaints += [{"ref": "GONE", "sent": date(2026, 1 + i, 1)} for i in range(12)]
    assert "no_leak" in lines(firm(tables={BILLS: complaints}))


def test_a_term_that_is_emptied_when_a_client_leaves() -> None:
    line = leaked(firm(each=lambda i, gone: {"months": None if gone else 12}))
    assert (line["code"], line["label"], line["leave_out"]["kind"]) == (
        "leak_alone",
        "Months to renewal",
        "step",
    )


def starts(i: int, gone: bool) -> Row:
    return {"since": date(2018, 1, 1) + timedelta(days=(i * 37) % 2600)}


def test_leaving_when_the_contract_ends_is_no_leak() -> None:
    """Everybody who leaves does so on the day of the renewal. That is what there is to learn."""

    def ends(i: int, gone: bool) -> Row:
        since = starts(i, gone)["since"].replace(day=1)
        month = since.replace(year=2026) if since.month < 9 else since.replace(year=2025)
        return {"since": since, "left": month if gone else None}

    assert "no_leak" in lines(firm(each=ends), 30)


def test_a_start_that_is_emptied_when_a_client_leaves() -> None:
    line = leaked(firm(each=lambda i, gone: {"since": None} if gone else starts(i, gone)))
    assert (line["code"], line["level"]) == ("leak_alone", "stop")


def test_a_number_that_means_closed() -> None:
    """In between the others it is neither the highest nor the lowest."""
    line = leaked(firm(each=lambda i, gone: {"staff": 3 if gone else [1, 2, 4, 5][i % 4]}))
    assert (line["code"], line["leave_out"]["id"]) == ("leak_value", "staff")


def test_a_long_list_of_rare_values_is_no_leak() -> None:
    """Few leave, so most towns have nobody who left, and that says nothing about the town."""
    towns = np.random.default_rng(1).integers(0, 100, 1500)
    given = firm(1500, 40, each=lambda i, gone: {"sector": f"Town {towns[i]}", **starts(i, gone)})
    assert "no_leak" in lines(given)


def test_copies_from_before_the_outcome_put_it_right() -> None:
    """The fee is set to zero on leaving. Whoever left after the first copy has the fee of the time in it."""

    def at(day: date) -> list[Row]:
        rows = [client(i, i < 120) for i in range(200)]
        for row in rows:
            if row["left"] and row["left"] <= day:
                row["fee"] = 0
            elif row["left"]:
                row["left"] = None
        return rows

    def level(first: date) -> str:
        days = [first + timedelta(days=30 * n) for n in range(40)]
        copies = [(day, at(day)) for day in days if day < TODAY] + [(TODAY, at(TODAY))]
        given = firm()
        made = asked(TODAY, {CLIENTS: copies}).tables[CLIENTS]
        found = lines(replace(given, tables={**given.tables, CLIENTS: made}))
        return next((line["level"] for code, line in found.items() if code.startswith("leak")), "ok")

    assert [level(day) for day in (TODAY, date(2026, 3, 5), date(2024, 8, 1))] == ["stop", "warn", "ok"]


def test_a_table_that_began_late_lost_nobody() -> None:
    """Most of those who left were gone before it began."""
    tables = {BILLS: [row for i in range(120, 200) for row in bills(i) if row["sent"] >= date(2026, 5, 1)]}
    given = firm(
        each=lambda i, gone: {"left": date(2025, 12, 1) + timedelta(days=i)} if gone else {}, tables=tables
    )
    assert "leak_covers" not in lines(given)


def test_a_young_table_is_no_leak() -> None:
    """In its first months the counts are unknown for everybody, and most of the time nobody left yet."""
    chance = np.random.default_rng(3)
    days = [TODAY - timedelta(days=n) for n in range(270)]
    rows = [
        {"ref": f"DEMO-{i:04}", "sent": day} for i in range(200) for day in days if chance.random() < 0.05
    ]
    given = firm(tables={BILLS: rows}, each=lambda i, gone: {**starts(i, gone), "reason": None})
    assert "no_leak" in lines(given)


def test_a_price_that_went_up_is_no_leak() -> None:
    """Those who left before the rise never had the new price. Both groups are judged by the same time."""
    copies = [
        (day, [client(i, i < 120, fee=100 + i % 50 + rise) for i in range(200) if not rise or i >= 120])
        for day, rise in ((date(2024, 1, 1), 0), (date(2026, 11, 1), 500))
    ]
    copies.append((TODAY, [client(i, i < 120, fee=100 + i % 50 + 500 * (i >= 120)) for i in range(200)]))
    given = firm()
    made = asked(TODAY, {CLIENTS: copies}).tables[CLIENTS]
    assert "no_leak" in lines(replace(given, tables={**given.tables, CLIENTS: made}))


@pytest.mark.parametrize("plans", [1, 3, 10])
@pytest.mark.parametrize("raised", [date(2025, 7, 1), date(2025, 9, 1), date(2025, 11, 1)])
def test_a_bill_that_went_up_for_everybody_is_no_leak(plans: int, raised: date) -> None:
    """Those who left are seen at an earlier time than those who stayed."""
    chance = np.random.default_rng(plans)
    months = [date(2024 + m // 12, 1 + m % 12, 1) for m in range(35)]
    stays = chance.geometric(0.03, 400)
    left = {i: TODAY - timedelta(days=1064 - 30 * int(n)) for i, n in enumerate(stays) if n < 35}
    rows = [
        {"ref": f"DEMO-{i:04}", "sent": day, "amount": (20 + 5 * (i % plans)) * (1.1 if day >= raised else 1)}
        for i in range(400)
        for day in months
        if day < left.get(i, TODAY)
    ]
    given = firm(400, 0, each=lambda i, _: {"left": left.get(i)}, tables={BILLS: rows})
    assert not [line for code, line in lines(given, 30).items() if code.startswith("leak")]


def test_who_left_before_the_first_review_lost_no_rows() -> None:
    """A review every 90 days, and a third of those who leave do so before their first."""

    def early(i: int, gone: bool) -> Row:
        since = date(2024, 6, 1) + timedelta(days=(i * 37) % 700)
        stayed = 35 + i % 55 if i % 3 else 200 + i
        return {"since": since, "left": since + timedelta(days=stayed) if gone else None}

    clients = [client(i, i < 120, **early(i, i < 120)) for i in range(400)]
    rows = [
        {"ref": c["ref"], "sent": day}
        for c in clients
        for n in range(1, 20)
        if (day := c["since"] + timedelta(days=90 * n)) < (c["left"] or TODAY)
    ]
    assert "leak_covers" not in lines(firm(400, 120, each=early, tables={BILLS: rows}))


def test_a_firm_that_grows_fast_has_no_leak_in_its_start_dates() -> None:
    """Those who joined after the first copy could not have left before it."""
    chance = np.random.default_rng(5)
    begun = [TODAY - timedelta(days=int(-365 * np.log2(1 - 0.95 * x))) for x in chance.random(1500)]
    left = [day + timedelta(days=int(n)) for day, n in zip(begun, chance.exponential(900, 1500), strict=True)]
    rows = [
        client(i, False, since=since, left=gone if gone < TODAY else None)
        for i, (since, gone) in enumerate(zip(begun, left, strict=True))
    ]
    days = [TODAY - timedelta(days=30 * n) for n in range(14, -1, -1)]
    copies = [
        (
            day,
            [
                {**row, "left": row["left"] if row["left"] and row["left"] <= day else None}
                for row in rows
                if row["since"] <= day
            ],
        )
        for day in days
    ]
    given = firm()
    made = asked(TODAY, {CLIENTS: copies}).tables[CLIENTS]
    assert "no_leak" in lines(replace(given, tables={**given.tables, CLIENTS: made}))


def test_leaving_after_the_first_year_is_no_leak() -> None:
    """Contracts of a year, and everybody who leaves does so when it ends."""

    def year(i: int, gone: bool) -> Row:
        if gone:
            since = date(2024, 3, 1) + timedelta(days=5 * i)
            return {"since": since, "left": since + timedelta(days=365)}
        return {"since": date(2024, 2, 1) + timedelta(days=(i * 37) % 900)}

    found = lines(firm(600, 100, each=year), 30)
    assert not [line for line in found.values() if line["level"] == "stop"]


def test_what_the_rows_of_those_who_left_held_was_taken_out() -> None:
    """The rows are there, and say nothing any more."""
    rows = [{**row, "amount": None if i < 120 else 5 + i % 3} for i in range(200) for row in bills(i)]
    line = leaked(firm(tables={BILLS: rows}))
    told = ("leak_alone", "stop", "Average amount in bills (90 days)")
    assert (line["code"], line["level"], line["label"]) == told


def test_an_average_that_tells_too_well_with_a_yes_or_no_that_has_a_day() -> None:
    """Everybody has one row, on a day of their own."""
    chance = np.random.default_rng(1)
    rows = [
        {**row, "amount": chance.normal(28 if i < 120 else 50, 20)} for i in range(300) for row in bills(i)
    ]

    def said(i: int, gone: bool) -> Row:
        return {"renews": gone, "left": date(2025, 6, 1) + timedelta(days=i)}

    outcome = {"kind": "yes_no", "column": "renews", "at": "left"}
    given = firm(300, 120, each=said, tables={BILLS: rows}, map=used(renews="role", outcome=outcome))
    line = leaked(given)
    told = ("leak_alone", "warn", "Average amount in bills (90 days)")
    assert (line["code"], line["level"], line["label"]) == told


@pytest.mark.parametrize(("stayed", "left", "code"), [(1, 0, "leak_alone"), (0.5, 0.5, "no_leak")])
def test_bills_that_only_those_who_stayed_paid_later_without_a_day(
    stayed: float, left: float, code: str
) -> None:
    """They are left out of the days before too, where they were open (FR-61)."""
    chance = np.random.default_rng(1)

    def one(i: int, row: Row) -> Row:
        if chance.random() < 0.5:
            return {**row, "due": row["sent"], "paid": row["sent"], "status": "Paid"}
        settled = chance.random() < (left if i < 120 else stayed)
        return {**row, "due": row["sent"], "paid": None, "status": "Paid" if settled else "Unpaid"}

    found = lines(firm(tables={BILLS: [one(i, row) for i in range(200) for row in bills(i)]}))
    assert code in found
    if code == "leak_alone":
        assert (found[code]["level"], found[code]["label"]) == ("stop", "Average days late (bills)")


def test_going_quiet_before_leaving_is_no_leak() -> None:
    """If everybody who leaves is quiet for nearly the whole window, that does tell too much."""

    def lost(i: int, row: Row) -> bool:
        gone = client(i, i < 120)["left"]
        return bool(gone and row["sent"] > gone - timedelta(days=40))

    rows = [{**row, "amount": 5 + i % 7} for i in range(200) for row in bills(i) if not lost(i, row)]
    assert not [x for x in lines(firm(tables={BILLS: rows})).values() if x["level"] == "stop"]


def test_a_value_that_only_those_who_left_have() -> None:
    line = leaked(firm(each=lambda i, gone: {"sector": "Closed"} if gone and i % 3 == 0 else {}))
    assert (line["code"], line["level"]) == ("leak_value", "warn")
    assert (line["yes"], line["rest"]) == (pytest.approx(1 / 3), 0)


def test_records_that_seem_to_have_been_there_always() -> None:
    line = lines(firm(each=lambda i, gone: {"since": None} if i % 10 == 0 else {}))["no_start"]
    assert line == {"code": "no_start", "level": "warn", "found": 20}
    assert "no_start" not in lines(firm())


def test_a_firm_without_contracts() -> None:
    steps = recipe([{"kind": "tenure"}])
    found = lines(firm(map=data_map(term=None, joins=[]), recipe=steps))
    assert {"records", "outcomes", "no_leak"} <= set(found)


def test_nobody_is_left_to_score() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": None}
    for each, there in ((lambda i, _: {"renews": i > 0}, False), (lambda *_: {"renews": True}, True)):
        found = lines(firm(each=each, map=used(renews="role", outcome=outcome)))
        assert ("nobody" in found) == there


def test_ranking() -> None:
    truth = np.array([True, True, False, False])
    assert ranked(np.array([2.0, 3.0, 0.0, 1.0]), truth) == 1
    assert ranked(np.array([0.0, 1.0, 2.0, 3.0]), truth) == 0
    assert ranked(np.array([1.0, 1.0, 1.0, 1.0]), truth) == 0.5
    assert ranked(np.array([1.0, 2.0, 1.0, 0.0]), truth) == 0.875
    assert ranked(np.array([1.0]), np.array([True])) == 0.5
