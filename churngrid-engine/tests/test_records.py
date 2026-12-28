"""Which copy, row and record a fact comes from, and which days there are to learn from."""

from datetime import date, timedelta
from typing import Any

import polars as pl
import pytest
from churngrid_service.errors import CannotDoError
from firm import BILLS, CALLS, CLIENTS, DETAILS, STEPS, Row, asked, data_map, recipe

from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD
from churngrid_engine.prepare import everyone, gather, history, prepare

TODAY = date(2026, 12, 1)
MARCH, JUNE = date(2026, 3, 1), date(2026, 6, 1)


def client(i: int, **more: Any) -> Row:
    blank = {"sector": "Law", "staff": 10, "since": date(2020, 1, 1), "months": 12, "fee": 100}
    blank |= {"renews": None, "reason": None, "left": None}
    return {"id": f"R{i}", "name": f"Firm {i}", "ref": f"DEMO-{i:03}", **blank, **more}


def bill(i: int, sent: date, **more: Any) -> Row:
    return {"ref": f"DEMO-{i:03}", "sent": sent, "due": sent, "paid": sent, "amount": 1, **more}


def firm(clients: Any, bills: Any = (), details: Any = (), calls: Any = ()) -> dict[str, Any]:
    """Tables with one copy each, made today, unless they come as copies."""
    given = {CLIENTS: clients, BILLS: bills, DETAILS: details, CALLS: calls}
    return {
        table: rows if rows and isinstance(rows[0], tuple) else [(TODAY, list(rows))]
        for table, rows in given.items()
    }


def facts(tables: dict[str, Any], *days: date, **changed: Any) -> dict[str, list[Any]]:
    ready = gather(asked(TODAY, tables, **changed))
    refs = ready.main.newest.select(RECORD).join(pl.DataFrame({AS_OF: days or [TODAY]}), how="cross")
    return prepare(ready, refs).rows.to_dict(as_series=False)


def test_a_day_sees_the_newest_copy_made_before_it() -> None:
    copies = [(MARCH, [client(1, fee=1)]), (JUNE, [client(1, fee=2)]), (TODAY, [client(1, fee=3)])]
    days = [date(2025, 1, 1), MARCH, MARCH + timedelta(days=1), JUNE, JUNE + timedelta(days=1), TODAY]
    # Before the first copy, the first stands in. Today is the copy in use, even when it was made this morning
    assert facts(firm(copies), *days)["column:fee"] == [1, 1, 1, 1, 2, 3]


def test_facts_say_since_when_they_are_known() -> None:
    details = [(JUNE, [{"ref": "DEMO-001", "tier": "Gold", "sites": 1, "debit": True}])]
    ready = gather(asked(TODAY, firm([(MARCH, [client(1)]), (TODAY, [client(1)])], details=details)))
    known = {fact.key: fact.known_from for fact in ready.facts}
    assert known["column:fee"] == known["renewal"] == known["ratio:fee/staff"] == MARCH
    assert known[f"{DETAILS}:lookup:tier"] == JUNE
    assert known["tenure"] is known[f"{BILLS}:count:90"] is None


def test_a_column_that_came_later_is_unknown_before() -> None:
    old = {k: v for k, v in client(1).items() if k != "staff"}
    ready = asked(TODAY, firm([(MARCH, [old]), (JUNE, [client(1)])]))
    table = ready.tables[CLIENTS]
    table.copies.frames[0].drop_in_place("staff")  # type: ignore[attr-defined]
    made = prepare(gather(ready), pl.DataFrame({RECORD: ["R1"] * 2, AS_OF: [JUNE, TODAY]})).rows
    assert made["column:staff"].to_list() == [None, 10]


def test_details_come_from_the_copy_of_that_day() -> None:
    def detail(tier: str) -> Row:
        return {"ref": "DEMO-001", "tier": tier, "sites": None, "debit": None}

    copies = [(MARCH, [detail("Silver")]), (JUNE, []), (TODAY, [detail("Gold")])]
    made = facts(firm([client(1)], details=copies), MARCH, JUNE, JUNE + timedelta(days=1), TODAY)
    # A record that had no row in a copy had no detail then
    assert made[f"{DETAILS}:lookup:tier"] == ["Silver", "Silver", None, "Gold"]


def test_repeats_leave_the_most_complete_row() -> None:
    twice = [client(1, sector=None, fee=1), client(1, fee=2), client(1, fee=3), client(2)]
    assert facts(firm(twice))["column:fee"] == [2, 100]
    # Without the step the last one counts
    without = recipe([step for step in STEPS if step["kind"] != "dedupe"])
    assert facts(firm(twice), recipe=without)["column:fee"] == [3, 100]


def test_spellings_are_put_right_in_every_copy() -> None:
    copies = [(MARCH, [client(1, sector="tech")]), (JUNE, [client(1, sector="Law")])]
    assert facts(firm(copies), JUNE, TODAY)["column:sector"] == ["Technology", "Law"]


def test_none_is_not_the_same_as_not_known() -> None:
    """FR-118, and records whose own ID is missing or shared with another."""
    clients = [client(1), client(2, ref=None), client(3, ref="X"), client(4, ref="X")]
    calls = [{"firm": "Firm 1", "on": date(2026, 11, 20), "minutes": 3}]
    made = facts(firm(clients, calls=calls), links={"Firm 1": "R1", "Firm 2": "R2"})
    assert made[f"{BILLS}:count:90"] == [0, None, None, None]
    assert made[f"{CALLS}:count:30"] == [1, 0, None, None]


def test_the_edges_of_a_window() -> None:
    days = [TODAY, TODAY - timedelta(days=1), TODAY - timedelta(days=90), TODAY - timedelta(days=91)]
    made = facts(firm([client(1)], [bill(1, day) for day in days]))
    assert (made[f"{BILLS}:count:90"], made[f"{BILLS}:trend:90"]) == ([2], [1])
    assert made[f"{BILLS}:since"] == [1]


def test_a_bill_that_is_still_open_is_late_up_to_the_day() -> None:
    due = TODAY - timedelta(days=30)
    rows = [
        bill(1, due, paid=None),
        bill(1, due, paid=due + timedelta(days=10)),
        bill(1, due, paid=due - timedelta(days=5)),
        # Nobody can be late for what has no day to pay by
        bill(1, due, due=None, paid=None),
    ]
    assert facts(firm([client(1)], rows))[f"{BILLS}:late:paid:180"] == [pytest.approx((30 + 10 + 0) / 3)]


def test_the_next_renewal() -> None:
    clients = [
        client(1, since=date(2025, 12, 1)),
        # On the last day of a short month, and after more than 60 terms
        client(2, since=date(2026, 8, 31), months=6),
        client(3, since=date(2000, 12, 2), months=1),
        client(4, months=0),
        client(5, months=None),
        client(6, since=None),
        client(7, since=date(2027, 1, 1)),
    ]
    made = facts(firm(clients))["renewal"]
    ends = [date(2027, 12, 1), date(2027, 2, 28), date(2026, 12, 2), None, None, None, date(2028, 1, 1)]
    assert made == [pytest.approx((end - TODAY).days / 30.44) if end else None for end in ends]


def test_nothing_is_divided_by_none() -> None:
    made = facts(firm([client(1, staff=0), client(2, staff=None), client(3, staff=8)]))
    assert made["ratio:fee/staff"] == [None, None, 12.5]


def test_what_was_left_out_does_not_come_back_through_a_sum() -> None:
    columns = [{"name": c.name, "use": "after" if c.name == "staff" else c.use} for c in data_map().columns]
    made = facts(firm([client(1)]), map=data_map(columns=columns))
    assert not {"column:staff", "ratio:fee/staff"} & set(made)


def test_a_table_that_is_not_used_makes_no_facts() -> None:
    off = recipe([{**step, "on": step.get("table") != BILLS or step["kind"] != "join"} for step in STEPS])
    assert not [key for key in facts(firm([client(1)]), recipe=off) if key.startswith(BILLS)]
    joins = [j.model_copy(update={"on": j.table != BILLS}) for j in data_map().joins]
    changed = data_map().model_copy(update={"joins": joins})
    assert not [key for key in facts(firm([client(1)]), map=changed) if key.startswith(BILLS)]


@pytest.mark.parametrize("kind", ["companies", "jev"])
def test_what_asks_outside_is_not_there_yet(kind: str) -> None:
    jev = {"table": CALLS, "column": "firm", "name": "Mood", "ask": "yes_no", "question": "Is it?"}
    more = {"column": "ref"} if kind == "companies" else {**jev, "choices": [], "model": "m", "days": 90}
    ready = {"recipe": recipe([*STEPS, {"kind": kind, **more, "on": False}])}
    facts(firm([client(1)]), **ready)
    with pytest.raises(CannotDoError, match="not available yet"):
        facts(firm([client(1)]), recipe=recipe([*STEPS, {"kind": kind, **more}]))


def test_the_outcome_is_never_a_fact() -> None:
    columns = [{"name": c.name, "use": "use" if c.name == "left" else c.use} for c in data_map().columns]
    with pytest.raises(CannotDoError, match="cannot be a fact"):
        facts(firm([client(1)]), map=data_map(columns=columns))


def test_a_column_or_table_that_is_gone_is_said_in_words() -> None:
    gone = recipe([*STEPS, {"kind": "mean", "table": BILLS, "column": "tax", "days": 90}])
    with pytest.raises(CannotDoError, match="Bills has no column “tax” any more"):
        facts(firm([client(1)]), recipe=gone)
    tables = firm([client(1)])
    del tables[BILLS]
    with pytest.raises(CannotDoError, match="not there any more"):
        facts(tables)


def test_two_steps_that_work_out_the_same_are_refused() -> None:
    with pytest.raises(CannotDoError, match="Two steps"):
        facts(firm([client(1)]), recipe=recipe([*STEPS, {"kind": "count", "table": BILLS, "days": 90}]))


def test_labels_are_never_the_same_twice() -> None:
    both = [*STEPS, {"kind": "lookup", "table": DETAILS, "column": "staff"}]
    ready = asked(TODAY, firm([client(1)]), recipe=recipe(both))
    ready.tables[DETAILS].types["staff"] = "number"  # type: ignore[index]
    labels = [fact.label for fact in gather(ready).facts]
    assert {"Staff", "Staff (details)"} <= set(labels)
    assert len(labels) == len(set(labels))


def test_who_is_active_today() -> None:
    clients = [
        client(1),
        client(2, left=TODAY),
        client(3, left=TODAY + timedelta(days=1)),
        client(4, since=TODAY + timedelta(days=1)),
        client(5, since=None),
    ]
    assert everyone(gather(asked(TODAY, firm(clients))))[RECORD].to_list() == ["R1", "R3", "R5"]


# History (FR-62)


def test_days_to_learn_from() -> None:
    clients = [
        client(1),
        client(2, since=date(2026, 7, 2), left=date(2026, 9, 30)),
        client(3, since=date(2026, 8, 2)),
    ]
    past = history(gather(asked(TODAY, firm(clients))), 90)
    assert (past.today, past.horizon, past.dated) == (TODAY, 90, True)
    of = {key[0]: rows for key, rows in past.rows.partition_by(RECORD, as_dict=True).items()}
    # Two years, up to the last day whose 90 days are over. The 2nd of September is the last of those
    assert of["R1"][AS_OF].to_list()[::23] == [date(2024, 10, 1), date(2026, 9, 1)]
    assert of["R1"].height == 24
    # From 30 days after it began, until it left
    assert of["R2"].select(AS_OF, OUTCOME, HAPPENED).rows() == [
        (date(2026, 8, 1), True, date(2026, 9, 30)),
        (date(2026, 9, 1), True, date(2026, 9, 30)),
    ]
    assert of["R3"][AS_OF].to_list() == [date(2026, 9, 1)]


def test_the_edge_of_the_window_after_a_day() -> None:
    clients = [
        client(1, left=date(2026, 9, 29)),
        client(2, left=date(2026, 9, 30)),
        client(3, left=date(2026, 9, 1)),
    ]
    past = history(gather(asked(TODAY, firm(clients))), 60).rows.filter(pl.col(AS_OF) == date(2026, 8, 1))
    # 60 days after the 1st of August is the 30th of September
    assert past.select(RECORD, OUTCOME).rows() == [("R1", True), ("R2", True), ("R3", True)]
    past = history(gather(asked(TODAY, firm(clients))), 30).rows.filter(pl.col(AS_OF) == date(2026, 9, 1))
    # Whoever left on the day is not there to ask about
    assert past.select(RECORD, OUTCOME).rows() == [("R1", True), ("R2", True)]


def test_no_day_is_later_than_the_copy_of_any_table_it_uses() -> None:
    """Its rows would seem to have stopped."""
    old = [(date(2026, 5, 20), [bill(1, MARCH)])]
    past = history(gather(asked(TODAY, firm([client(1)], old))), 30)
    assert past.rows[AS_OF].max() == date(2026, 5, 1)


def test_yes_or_no_with_the_day_it_was_recorded() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": "left"}
    clients = [
        client(1, renews=True, left=MARCH),
        client(2, renews=False, left=JUNE),
        client(3, renews=None, left=JUNE),
        # Recorded, and nobody knows when
        client(4, renews=True),
    ]
    columns = [{"name": c.name, "use": "role" if c.name == "renews" else c.use} for c in data_map().columns]
    given = gather(asked(TODAY, firm(clients), map=data_map(outcome=outcome, columns=columns)))
    past = history(given, 30)
    assert past.rows.select(RECORD, AS_OF, OUTCOME).rows() == [("R1", MARCH, True), ("R2", JUNE, False)]
    assert past.dated
    assert HAPPENED not in past.rows.columns


def test_yes_or_no_without_a_day_is_not_dated() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": None}
    columns = [{"name": c.name, "use": "role" if c.name == "renews" else c.use} for c in data_map().columns]
    clients = [client(1, renews=True), client(2)]
    past = history(gather(asked(TODAY, firm(clients), map=data_map(outcome=outcome, columns=columns))), 30)
    assert past.rows.select(RECORD, AS_OF, OUTCOME).rows() == [("R1", TODAY, True)]
    assert not past.dated
