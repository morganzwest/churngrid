"""The two promises that every fact keeps (FR-60, FR-61): nothing of a reference date or after it changes
the fact for that date, and one record alone gets the same answer as among all others."""

from datetime import date, timedelta
from typing import Any

import polars as pl
import pytest
from firm import (
    BILLS,
    CALLS,
    CLIENTS,
    DETAILS,
    STEPS,
    Row,
    alone,
    asked,
    data_map,
    of_others,
    of_run,
    recipe,
    shapes,
)
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from churngrid_engine.facts import AS_OF, RECORD
from churngrid_engine.prepare import days_of, everyone, facts_of_one, gather, prepare, rows_today
from churngrid_engine.prepare.matching import is_id
from churngrid_engine.prepare.steps import STEPS as KINDS

DAY = date(2026, 6, 10)
TODAY = date(2026, 12, 1)
SECTORS = ["Technology", "tech", "Law", None]
NUMBERS = st.none() | st.integers(1, 400).map(lambda n: n / 4)

many = settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])


def days(first: int, last: int) -> st.SearchStrategy[date]:
    return st.integers(first, last).map(lambda n: DAY + timedelta(days=n))


BEFORE = days(-900, -1)
FROM_THEN_ON = days(0, 170)
WHENEVER = days(-900, 170)


def client(i: int, left: st.SearchStrategy[date | None]) -> st.SearchStrategy[Row]:
    """Who it is stays the same. All else may change."""
    return st.fixed_dictionaries(
        {
            "id": st.just(f"R{i}"),
            "name": st.just(f"Firm {i}"),
            "ref": st.just(f"DEMO-{i:03}"),
            "sector": st.sampled_from(SECTORS),
            "staff": NUMBERS,
            "since": st.none() | WHENEVER,
            "months": st.sampled_from([None, 0, 1, 12, 36]),
            "fee": NUMBERS,
            "renews": st.sampled_from([True, False, None]),
            "reason": st.sampled_from(["Price", None]),
            "left": left,
        }
    )


def bill(who: st.SearchStrategy[int], sent: st.SearchStrategy[date], paid: Any) -> st.SearchStrategy[Row]:
    return st.fixed_dictionaries(
        {
            "ref": who.map(lambda i: f"DEMO-{i:03}") | who.map(lambda i: f"demo {i}"),
            "sent": sent,
            "due": st.none() | WHENEVER,
            "paid": paid,
            "amount": NUMBERS,
            "status": st.sampled_from(["Paid", "Unpaid", None]),
        }
    )


def call(who: st.SearchStrategy[int], on: st.SearchStrategy[date]) -> st.SearchStrategy[Row]:
    return st.fixed_dictionaries({"firm": who.map(lambda i: f"Firm {i}"), "on": on, "minutes": NUMBERS})


def detail(i: int) -> st.SearchStrategy[Row]:
    return st.fixed_dictionaries(
        {
            "ref": st.just(f"DEMO-{i:03}"),
            "tier": st.sampled_from(["Gold", "Silver", None]),
            "sites": NUMBERS,
            "debit": st.sampled_from([True, False, None]),
        }
    )


# Rows of others, so that a table began long ago, or began late, or went silent, or has hardly any rows
NO_BILL: Row = {"ref": "GONE 0", "due": None, "paid": None, "amount": None, "status": None}
NO_CALL: Row = {"firm": "Gone", "minutes": None}
SILENCE = st.integers(0, 120).map(lambda n: timedelta(days=n))
EVERY = st.sampled_from([1, 7, 30, 300, 400])
HOW_MANY = st.sampled_from([0, 3, 12, 60])


@st.composite
def firms(draw: Any) -> tuple[int, dict[str, Any]]:
    """What there is to know before the day, for up to four clients."""
    size = draw(st.integers(1, 4))
    who = st.integers(1, size)
    # The day itself is not before it, and neither is a copy that was made on it
    made = [
        DAY - timedelta(days=n) for n in sorted(draw(st.sets(st.integers(1, 200), min_size=1, max_size=2)))
    ]
    return size, {
        CLIENTS: [
            (on, [draw(client(i, st.none() | BEFORE)) for i in range(1, size + 1)]) for on in made[::-1]
        ],
        DETAILS: [(on, [draw(detail(i)) for i in range(1, size + 1)]) for on in made[::-1]],
        # Paid before the day, or still open on it
        BILLS: draw(st.lists(bill(who, BEFORE, st.none() | BEFORE), max_size=12))
        + of_others(NO_BILL, "sent", DAY - draw(SILENCE), draw(EVERY))[: draw(HOW_MANY)],
        CALLS: draw(st.lists(call(who, BEFORE), max_size=8))
        + of_others(NO_CALL, "on", DAY - draw(SILENCE), draw(EVERY))[: draw(HOW_MANY)],
    }


def later(draw: Any, size: int, before: dict[str, Any]) -> dict[str, Any]:
    """The same past, with something else after it: other payments, rows, values and copies. Nothing is paid
    later without a day, because such a row is left out of the days before too, and the fact says so."""
    who = st.integers(1, size + 2)
    new = draw(st.integers(0, 2))
    made = [
        DAY + timedelta(days=n) for n in sorted(draw(st.sets(st.integers(0, 170), min_size=1, max_size=2)))
    ]
    bills = [
        {**row, "paid": draw(st.none() | FROM_THEN_ON)}
        if row["paid"] is None and row["status"] != "Paid"
        else row
        for row in before[BILLS]
    ]
    bills += draw(st.lists(bill(who, FROM_THEN_ON, st.none() | WHENEVER), max_size=6))
    calls = before[CALLS] + draw(st.lists(call(who, FROM_THEN_ON), max_size=6))
    if draw(st.booleans()):
        bills += of_others(NO_BILL, "sent", TODAY, 7)[:20]
        calls += of_others(NO_CALL, "on", TODAY, 7)[:20]
    clients = [draw(client(i, st.none() | FROM_THEN_ON)) for i in range(1, size + 1 + new)]
    return {
        CLIENTS: before[CLIENTS] + [(on, clients) for on in made],
        DETAILS: before[DETAILS] + [(on, [draw(detail(i)) for i in range(1, size + 1 + new)]) for on in made],
        BILLS: [(made[-1], draw(st.permutations(bills)))],
        CALLS: [(made[-1], draw(st.permutations(calls)))],
    }


@many
@given(st.data())
def test_nothing_from_the_day_on_changes_a_fact(data: st.DataObject) -> None:
    size, before = data.draw(firms())
    refs = pl.DataFrame({RECORD: [f"R{i}" for i in range(1, size + 1)], AS_OF: DAY})
    # Whose name was linked by then also depends on which names had turned up
    seen = {row["firm"] for row in before[CALLS]}
    links = {f"Firm {i}": f"R{i}" for i in range(1, size + 1)}
    known = {name: record for name, record in links.items() if name in seen}
    one, other = (
        prepare(gather(asked(TODAY, later(data.draw, size, before), linked)), refs)
        for linked in (links, known)
    )
    assert {step["kind"] for step in STEPS} == set(KINDS) - {"companies", "jev"}
    assert one.rows.height == size
    for fact in one.facts:
        assert one.rows[fact.key].to_list() == other.rows[fact.key].to_list(), fact.label


@many
@given(st.data())
def test_one_record_alone_is_the_same_as_among_others(data: st.DataObject) -> None:
    size, before = data.draw(firms())
    tables = later(data.draw, size, before)
    ready = gather(asked(TODAY, tables))
    together = prepare(ready, everyone(ready), now=True).rows

    # Whichever record it is, it gives the same as with the others
    one = data.draw(st.sampled_from(tables[CLIENTS][-1][1]))
    if not one["since"] or one["since"] <= TODAY:
        number = int(one["id"][1:])
        own = {
            BILLS: [r for r in tables[BILLS][-1][1] if int(r["ref"].replace("-", " ").split()[1]) == number],
            DETAILS: [r for r in tables[DETAILS][-1][1] if r["ref"] == one["ref"]],
            CALLS: [r for r in tables[CALLS][-1][1] if r["firm"] == one["name"]],
        }
        given = alone(one, own, stored=True, says=days_of(ready))
        # What the model learned came from other copies
        learned = gather(asked(TODAY, later(data.draw, size, before))).facts
        made, _ = facts_of_one(data_map(), recipe(), shapes(ready), given, TODAY, learned)
        wanted = together.filter(pl.col(RECORD) == one["id"])
        assert not wanted.height or made.rows.row(0) == wanted.row(0)

    # And so does one pair alone, among other days and records
    day = data.draw(st.sampled_from([TODAY, DAY, DAY - timedelta(days=100)]))
    everybody = pl.DataFrame({RECORD: [c["id"] for c in tables[CLIENTS][-1][1]]}).join(
        pl.DataFrame({AS_OF: [TODAY, DAY, DAY - timedelta(days=100)]}), how="cross"
    )
    pair = (pl.col(RECORD) == one["id"]) & (pl.col(AS_OF) == day)
    assert prepare(ready, everybody.filter(pair)).rows.equals(prepare(ready, everybody).rows.filter(pair))


@many
@given(st.data())
def test_one_record_out_of_the_rows_of_a_run_is_the_same_as_in_it(data: st.DataObject) -> None:
    size, before = data.draw(firms())
    links = {f"Firm {i}": f"R{i}" for i in range(1, size + 1)}
    given = asked(TODAY, later(data.draw, size, before), links)
    ready = gather(given)
    together = prepare(ready, everyone(ready), now=True).rows
    kept = list(rows_today(given))
    for i, join in enumerate(given.joins.values()):
        if join.by == "id":
            own = pl.col(f"c{kept[0].columns.index(join.main)}")
            # Whoever has no ID in the other table is neither told nor untold (FR-118)
            lacks = kept[0].rows.select(is_id(own).fill_null(False).not_()).to_series()
            assert kept[0].rows[f"told_{i}"].is_null().equals(lacks, check_names=False)
    for own in kept[1:]:
        join = given.joins[own.table]
        if join.date:
            day = f"c{own.columns.index(join.date)}"
            assert own.rows.equals(
                own.rows.sort(RECORD, day, descending=[False, True], nulls_last=True, maintain_order=True)
            )
    for row in together.iter_rows(named=True):
        one = of_run(kept, row[RECORD], days_of(ready))
        made, _ = facts_of_one(data_map(), recipe(), shapes(ready), one, TODAY, ready.facts)
        assert made.rows.row(0, named=True) == row


FIRST = {
    "id": "R1",
    "name": "Firm 1",
    "ref": "DEMO-001",
    "sector": "Law",
    "staff": 10.0,
    "since": date(2025, 1, 1),
    "months": 12.0,
    "fee": 100.0,
    "renews": True,
    "reason": None,
    "left": None,
}
OLD = DAY - timedelta(days=10)
A_BILL = {"ref": "DEMO-001", "sent": OLD, "due": OLD, "paid": OLD, "amount": 5.0}
WELL_BEFORE = {**A_BILL, "sent": DAY - timedelta(days=100)}
DETAIL = {"ref": "DEMO-001", "tier": "Gold", "sites": 1.0, "debit": True}
A_CALL = {"firm": "Firm 1", "on": OLD, "minutes": 4.0}


@pytest.mark.parametrize(
    ("key", "table", "changed"),
    [
        ("column:sector", CLIENTS, {**FIRST, "sector": "tech"}),
        ("column:staff", CLIENTS, {**FIRST, "staff": 11.0}),
        ("column:renews", CLIENTS, {**FIRST, "renews": False}),
        ("tenure", CLIENTS, {**FIRST, "since": date(2025, 2, 1)}),
        ("renewal", CLIENTS, {**FIRST, "months": 18.0}),
        ("ratio:fee/staff", CLIENTS, {**FIRST, "fee": 90.0}),
        (f"{BILLS}:late:paid:180", BILLS, {**A_BILL, "paid": None}),
        (f"{BILLS}:count:90", BILLS, WELL_BEFORE),
        (f"{BILLS}:trend:90", BILLS, WELL_BEFORE),
        (f"{BILLS}:since", BILLS, WELL_BEFORE),
        (f"{BILLS}:mean:amount:90", BILLS, {**A_BILL, "amount": 6.0}),
        (f"{DETAILS}:lookup:tier", DETAILS, {**DETAIL, "tier": "Silver"}),
        (f"{DETAILS}:lookup:sites", DETAILS, {**DETAIL, "sites": 2.0}),
        (f"{DETAILS}:lookup:debit", DETAILS, {**DETAIL, "debit": False}),
        (f"{CALLS}:count:30", CALLS, {**A_CALL, "on": OLD - timedelta(days=30)}),
        (f"{CALLS}:mean:minutes:90", CALLS, {**A_CALL, "minutes": 8.0}),
    ],
)
def test_what_came_before_does_change_each_fact(key: str, table: str, changed: Row) -> None:
    """Without this, a step that always said the same would keep the promise above."""
    before = {CLIENTS: FIRST, BILLS: A_BILL, DETAILS: DETAIL, CALLS: A_CALL}
    others = {BILLS: of_others(NO_BILL, "sent", DAY), CALLS: of_others(NO_CALL, "on", DAY)}
    refs = pl.DataFrame({RECORD: ["R1"], AS_OF: [DAY]})

    def fact(rows: dict[str, Row]) -> object:
        made = prepare(
            gather(
                asked(
                    TODAY,
                    {t: [(DAY, [row, *others.get(t, [])])] for t, row in rows.items()},
                )
            ),
            refs,
        )
        assert [f.key for f in made.facts].count(key) == 1
        return made.rows[key][0]

    assert fact(before) != fact({**before, table: changed})
