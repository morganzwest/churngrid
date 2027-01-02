"""Which copy, row and record a fact comes from, and which days there are to learn from."""

from dataclasses import replace
from datetime import date, timedelta
from typing import Any

import polars as pl
import pytest
from churngrid_service.errors import CannotDoError
from firm import BILLS, CALLS, CLIENTS, DETAILS, STEPS, Row, asked, data_map, join, of_others, recipe

from churngrid_engine.dataset import fingerprint
from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD
from churngrid_engine.prepare import Asked, days_of, everyone, gather, history, prepare, reference_days
from churngrid_engine.prepare.records import day_number
from churngrid_engine.prepare.tables import held

TODAY = date(2026, 12, 1)
MARCH, JUNE = date(2026, 3, 1), date(2026, 6, 1)


def client(i: int, **more: Any) -> Row:
    blank = {"sector": "Law", "staff": 10, "since": date(2020, 1, 1), "months": 12, "fee": 100}
    blank |= {"renews": None, "reason": None, "left": None}
    return {"id": f"R{i}", "name": f"Firm {i}", "ref": f"DEMO-{i:03}", **blank, **more}


def bill(i: int, sent: date, **more: Any) -> Row:
    return {"ref": f"DEMO-{i:03}", "sent": sent, "due": sent, "paid": sent, "amount": 1, **more}


LONG_AGO = date(2015, 1, 1)
BILLS_OF_OTHERS = of_others(
    {"ref": "GONE", "due": LONG_AGO, "paid": LONG_AGO, "amount": 1}, "sent", until=TODAY
)
CALLS_OF_OTHERS = of_others({"firm": "Gone", "minutes": 1}, "on", until=TODAY)


def firm(clients: Any, bills: Any = (), details: Any = (), calls: Any = ()) -> dict[str, Any]:
    """Tables with one copy each, made today, unless they come as copies."""
    if not (bills and isinstance(bills[0], tuple)):
        bills, calls = [*BILLS_OF_OTHERS, *bills], [*CALLS_OF_OTHERS, *calls]
    given = {CLIENTS: clients, BILLS: bills, DETAILS: details, CALLS: calls}
    return {
        table: rows if rows and isinstance(rows[0], tuple) else [(TODAY, list(rows))]
        for table, rows in given.items()
    }


def with_column(given: Asked, table: str, frame: pl.DataFrame) -> Asked:
    """The same with a first column, a number, that the firm does not have."""
    old = given.tables[table]
    made = held(table, old.name, {frame.columns[0]: "number", **old.types}, [(TODAY, frame)])
    return replace(given, tables={**given.tables, table: made})


def facts(tables: dict[str, Any], *days: date, **changed: Any) -> dict[str, list[Any]]:
    ready = gather(asked(TODAY, tables, **changed))
    refs = ready.main.newest.select(RECORD).join(pl.DataFrame({AS_OF: days or [TODAY]}), how="cross")
    now = pl.col(AS_OF) == TODAY
    made = [prepare(ready, refs.filter(~now)).rows, prepare(ready, refs.filter(now), now=True).rows]
    return pl.concat(made).sort(RECORD, AS_OF).to_dict(as_series=False)


def test_a_day_sees_the_newest_copy_made_before_it() -> None:
    copies = [(MARCH, [client(1, fee=1)]), (JUNE, [client(1, fee=2)]), (TODAY, [client(1, fee=3)])]
    days = [date(2025, 1, 1), MARCH, MARCH + timedelta(days=1), JUNE, JUNE + timedelta(days=1), TODAY]
    # Before the first copy, the first stands in. Today is the copy in use, even when it was made this morning
    assert facts(firm(copies), *days)["column:fee"] == [1, 1, 1, 1, 2, 3]


def test_facts_say_since_when_they_are_known() -> None:
    details = [(JUNE, [{"ref": "DEMO-001", "tier": "Gold", "sites": 1, "debit": True}])]
    ready = gather(asked(TODAY, firm([(MARCH, [client(1)]), (TODAY, [client(1)])], details=details)))
    known = {fact.key: fact.known_from for fact in ready.facts}
    assert known["column:fee"] == known["renewal"] == known["ratio:fee/staff"] == known["tenure"] == MARCH
    assert known[f"{DETAILS}:lookup:tier"] == JUNE
    assert known[f"{BILLS}:count:90"] is None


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


def test_who_came_back_has_the_row_of_the_latest_start() -> None:
    twice = [client(1, since=JUNE, sector=None, fee=2), client(1, since=MARCH, fee=1)]
    assert facts(firm(twice))["column:fee"] == [2]


def test_spellings_are_put_right_in_every_copy() -> None:
    copies = [(MARCH, [client(1, sector="tech")]), (JUNE, [client(1, sector="Law")])]
    assert facts(firm(copies), JUNE, TODAY)["column:sector"] == ["Technology", "Law"]


def test_none_is_not_the_same_as_not_known() -> None:
    """FR-118, and records whose own ID is missing or shared with another."""
    clients = [client(1), client(2, ref=None), client(3, ref="X"), client(4, ref="X")]
    calls = [{"firm": "Firm 1", "on": date(2026, 11, 20), "minutes": 3}]
    made = facts(firm(clients, calls=calls), links={"Firm 1": "R1", "Firm 2": "R2"})
    assert made[f"{BILLS}:count:90"] == [0, None, None, None]
    # Nobody can say of R2 whether its calls are under that name
    assert made[f"{CALLS}:count:30"] == [1, None, None, None]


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
        # Nobody can be late for what has no day to pay by, or for what is not due yet
        bill(1, due, due=None, paid=None),
        bill(1, due, due=TODAY + timedelta(days=5), paid=None),
        bill(1, due, due=TODAY, paid=due),
    ]
    assert facts(firm([client(1)], rows))[f"{BILLS}:late:paid:180"] == [pytest.approx((30 + 10 + 0) / 3)]


def test_a_bill_that_was_paid_on_a_day_that_nobody_knows_is_left_out() -> None:
    due = TODAY - timedelta(days=30)
    rows = [
        bill(1, due, paid=None, status="Paid"),
        bill(1, due, paid=None, status="Unpaid"),
        bill(1, due, paid=due + timedelta(days=10), status="Paid"),
        # Nothing else fell due, so nobody can say
        bill(2, due, paid=None, status="PAID_IN_FULL"),
        # What nobody says is paid is not
        bill(3, due, paid=None, status=None),
        bill(4, due, paid=None, status="Part paid"),
    ]
    given = firm([client(i) for i in range(1, 5)], rows)
    key, before = f"{BILLS}:late:paid:180", TODAY - timedelta(days=10)
    assert facts(given, before, TODAY)[key] == [15, 20, None, None, 20, 30, 20, 30]

    def known(**changed: Any) -> date | None:
        return next(f.known_from for f in gather(asked(TODAY, given, **changed)).facts if f.key == key)

    # Whether they were paid on a day before the newest copy is not known
    assert known() == TODAY
    # A recipe from before there was such a setting says what it always said
    old = recipe([{k: v for k, v in step.items() if k != "status"} for step in STEPS])
    assert facts(given, recipe=old)[key] == [pytest.approx((30 + 30 + 10) / 3), 30, 30, 30]
    assert known(recipe=old) is None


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
    (frame,) = ready.tables[DETAILS].copies.frames  # type: ignore[attr-defined]
    more = with_column(ready, DETAILS, frame.insert_column(0, pl.Series("staff", [], pl.Float64)))
    labels = [fact.label for fact in gather(more).facts]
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


# What a table can speak for


def weekly(first: date, last: date, i: int = 1) -> list[Row]:
    return [bill(i, first + timedelta(days=n)) for n in range(0, (last - first).days + 1, 7)]


def test_before_a_table_began_its_rows_are_not_none() -> None:
    ready = gather(asked(TODAY, {**firm([client(1), client(2)]), BILLS: [(TODAY, weekly(JUNE, TODAY))]}))
    known = {fact.key: fact.known_from for fact in ready.facts}
    count, trend, since = (f"{BILLS}:{kind}" for kind in ("count:90", "trend:90", "since"))
    assert known[count] == JUNE + timedelta(days=90)
    assert known[trend] == JUNE + timedelta(days=180)
    days = [known[count] - timedelta(days=1), known[count], known[trend] - timedelta(days=1), known[trend]]
    made = prepare(ready, pl.DataFrame({RECORD: "R2", AS_OF: days})).rows
    assert made[count].to_list() == [None, 0, 0, 0]
    assert made[trend].to_list() == [None, None, None, 0]
    assert made[since].to_list() == [None] * 4


def test_the_day_that_means_no_day_is_not_where_a_table_began() -> None:
    rows = [bill(1, date(1970, 1, 1)), bill(1, date(1900, 1, 1)), *weekly(JUNE, TODAY)]
    ready = gather(asked(TODAY, {**firm([client(1)]), BILLS: [(TODAY, rows)]}))
    assert days_of(ready)[BILLS] == (JUNE, TODAY)
    # And nobody had anything on it
    alone = prepare(
        gather(asked(TODAY, {**firm([client(1)]), BILLS: [(TODAY, [*BILLS_OF_OTHERS, rows[0]])]})),
        pl.DataFrame({RECORD: "R1", AS_OF: TODAY}),
    )
    assert alone.rows[f"{BILLS}:since"].to_list() == [None]


def test_a_table_that_stopped_does_not_make_everybody_quiet() -> None:
    rows = [*weekly(MARCH, date(2026, 8, 30)), *weekly(MARCH, date(2026, 5, 31), 2)]
    tables = {**firm([client(1), client(2)]), BILLS: [(TODAY, rows)]}
    # As it was the day after the last row
    assert facts(tables)[f"{BILLS}:since"] == [1, 92]
    ready = gather(asked(TODAY, tables))
    assert days_of(ready)[BILLS] == (MARCH, date(2026, 8, 31))
    # What is learned from the time after it is the same
    past = history(ready, 30).rows.filter(pl.col(AS_OF) == date(2026, 10, 25))
    assert past[f"{BILLS}:since"].to_list() == [1, 92]


def test_a_row_of_today_does_not_make_a_table_go_on() -> None:
    """It is not before today, so nobody's facts may change with it."""
    rows = weekly(MARCH, date(2026, 8, 30))
    made = [
        facts({**firm([client(1), client(2)]), BILLS: [(TODAY, [*rows, *more])]})
        for more in ([], [bill(2, TODAY)])
    ]
    assert made[0] == made[1]


def test_a_silence_in_between_is_not_none_either() -> None:
    """Told from what came before each day, and not from the rows that came after it."""
    rows = [*weekly(date(2025, 1, 1), date(2025, 6, 4)), *weekly(date(2026, 1, 7), TODAY)]
    tables = {**firm([client(1)]), BILLS: [(TODAY, rows)]}
    made = facts(tables, date(2025, 6, 5), date(2025, 10, 1), date(2026, 1, 1), date(2026, 6, 1))
    assert made[f"{BILLS}:count:90"] == [13, 13, 13, 13]
    assert made[f"{BILLS}:since"] == [1, 1, 1, 5]


def test_one_wrong_date_long_ago_changes_nothing() -> None:
    rows = weekly(JUNE, date(2026, 8, 30))
    one, other = (
        gather(asked(TODAY, {**firm([client(1), client(2)]), BILLS: [(TODAY, [*rows, *more])]}))
        for more in ([], [bill(2, date(2005, 1, 1))])
    )
    assert one.facts == other.facts
    assert days_of(one) == days_of(other)
    assert days_of(one)[BILLS] == (JUNE, date(2026, 8, 25))
    refs = pl.DataFrame({RECORD: "R1", AS_OF: [date(2026, 2, 1), date(2026, 7, 1), TODAY]})
    assert prepare(one, refs).rows.equals(prepare(other, refs).rows)


def test_what_a_table_held_after_a_year_without_rows_is_unknown() -> None:
    rows = [bill(1, date(2024, 1, 1)), bill(1, date(2024, 2, 1))]
    tables = {**firm([client(1)]), BILLS: [(TODAY, rows)]}
    made = facts(tables, date(2024, 6, 1), date(2025, 1, 31), date(2025, 2, 2))
    assert made[f"{BILLS}:count:90"] == [0, 0, None]


def test_a_name_that_turns_up_later_is_unknown_before() -> None:
    """That somebody will be matched one day says that they are still there on that day."""
    calls = [{"firm": f"Firm {i}", "on": day, "minutes": 1} for i, day in ((1, JUNE), (2, MARCH))]
    made = facts(firm([client(1), client(2)], calls=calls), JUNE, JUNE + timedelta(days=1), TODAY)
    # R1 on each day, and then R2
    assert made[f"{CALLS}:count:30"] == [None, 1, 0, 0, 0, 0]


def test_a_column_that_came_later_is_known_since_then() -> None:
    copies = [(day, [client(1, staff=None if day == MARCH else 9)]) for day in (MARCH, JUNE, TODAY)]
    known = {f.key: f.known_from for f in gather(asked(TODAY, firm(copies))).facts}
    assert (known["column:fee"], known["column:staff"], known["ratio:fee/staff"]) == (MARCH, JUNE, JUNE)


def test_a_table_with_nothing_in_it_is_known_since_its_first_copy() -> None:
    known = {f.key: f.known_from for f in gather(asked(TODAY, firm([client(1)]))).facts}
    assert known[f"{DETAILS}:lookup:tier"] == TODAY


def test_an_id_that_was_taken_away_still_leads_to_its_rows() -> None:
    copies = [(JUNE, [client(1)]), (TODAY, [client(1, ref=None)])]
    made = facts(firm(copies, [bill(1, TODAY - timedelta(days=5))]))
    assert (made[f"{BILLS}:since"], made[f"{BILLS}:count:90"]) == ([5], [1])


def test_the_history_does_not_depend_on_today() -> None:
    """Or the same copies, map and recipe would give another dataset tomorrow (FR-63)."""
    tables = firm([client(i, left=date(2026, 10, i), renews=i > 2) for i in range(1, 6)], weekly(JUNE, TODAY))
    columns = [{"name": c.name, "use": "role" if c.name == "renews" else c.use} for c in data_map().columns]
    for outcome in (
        {"kind": "date", "column": "left", "at": None},
        {"kind": "yes_no", "column": "renews", "at": "left"},
        {"kind": "yes_no", "column": "renews", "at": None},
    ):
        given = {"map": data_map(outcome=outcome, columns=columns)}
        one, other = (
            history(gather(asked(day, tables, **given)), 30) for day in (TODAY, TODAY + timedelta(days=40))
        )
        assert one.rows.height
        assert fingerprint(one) == fingerprint(other)


def test_an_answer_of_this_morning_is_not_learned_from_with_this_mornings_values() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": "left"}
    columns = [{"name": c.name, "use": "role" if c.name == "renews" else c.use} for c in data_map().columns]
    copies = [
        (JUNE, [client(1, renews=None, fee=100)]),
        (TODAY, [client(1, renews=True, left=TODAY, fee=0)]),
    ]
    past = history(gather(asked(TODAY, firm(copies), map=data_map(outcome=outcome, columns=columns))), 30)
    assert past.rows["column:fee"].to_list() == [100]


def test_an_old_copy_speaks_for_the_day_it_was_made() -> None:
    copied = TODAY - timedelta(days=40)
    rows = [*BILLS_OF_OTHERS, bill(1, copied - timedelta(days=2)), bill(1, copied - timedelta(days=80))]
    made = facts({**firm([client(1)]), BILLS: [(copied, rows)]})
    assert (made[f"{BILLS}:since"], made[f"{BILLS}:count:90"]) == ([2], [2])


def test_an_average_that_is_filled_in_later_was_not_known_before() -> None:
    """Such as the hours of a ticket, which are there once it is closed."""
    days = [TODAY - timedelta(days=n) for n in range(1, 200)]
    late = [bill(1, day, amount=None if (TODAY - day).days < 30 else 5) for day in days]
    never = [bill(1, day, amount=None if n % 2 else 5) for n, day in enumerate(days)]
    for rows, known in ((late, TODAY), (never, None)):
        ready = gather(asked(TODAY, {**firm([client(1)]), BILLS: [(TODAY, rows)]}))
        (fact,) = (f for f in ready.facts if f.key == f"{BILLS}:mean:amount:90")
        assert fact.known_from == known


def test_the_main_table_cannot_join_itself() -> None:
    again = data_map(joins=[join(CLIENTS, "ref", "ref", "since")])
    with pytest.raises(CannotDoError, match="joined to itself"):
        facts(firm([client(1)]), map=again, recipe=recipe([{"kind": "join", "table": CLIENTS}]))


def test_an_id_that_is_far_too_long_is_refused_without_saying_it() -> None:
    with pytest.raises(CannotDoError, match="longer than 200") as caught:
        facts(firm([{**client(1), "id": "R" * 201}]), links={})
    assert "RRR" not in str(caught.value)


def test_a_newest_copy_without_a_column_is_refused() -> None:
    ready = asked(TODAY, firm([client(1)]))
    ready.tables[CLIENTS].copies.frames[0].drop_in_place("staff")  # type: ignore[attr-defined]
    with pytest.raises(CannotDoError, match="not what it should be"):
        gather(ready)


@pytest.mark.parametrize("name", ["*", "^fee$", "^.*$"])
def test_a_column_may_be_called_anything(name: str) -> None:
    """Some names are patterns to the library that reads the tables."""
    given = asked(TODAY, firm([client(1)]))
    (frame,) = given.tables[CLIENTS].copies.frames  # type: ignore[attr-defined]
    more = with_column(given, CLIENTS, frame.insert_column(0, pl.Series(name, [7.0])))
    uses = [*data_map().columns, {"name": name, "use": "use"}]
    ready = gather(replace(more, map=data_map(columns=uses)))
    assert prepare(ready, everyone(ready), now=True).rows[f"column:{name}"].to_list() == [7]


# History (FR-62)


def test_days_to_learn_from() -> None:
    clients = [
        client(1),
        client(2, since=date(2026, 6, 13), left=date(2026, 9, 30)),
        client(3, since=date(2026, 7, 9)),
    ]
    past = history(gather(asked(TODAY, firm(clients))), 90)
    assert (past.today, past.horizon, past.dated) == (TODAY, 90, True)
    of = {key[0]: rows for key, rows in past.rows.partition_by(RECORD, as_dict=True).items()}
    # Up to the last one whose 90 days are over. The 2nd of September is the last day of those
    days = of["R1"][AS_OF].to_list()
    assert (len(days), days[0], days[-1]) == (24, date(2024, 9, 15), date(2026, 8, 8))
    # One in each month, each on another day of it, and on every day of the week
    assert len({(day.year, day.month) for day in days}) == len({day.day for day in days}) == 24
    assert len({day.weekday() for day in days}) == 7
    # From 30 days after it began, until it left
    assert of["R2"].select(AS_OF, OUTCOME, HAPPENED).rows() == [
        (date(2026, 7, 13), True, date(2026, 9, 30)),
        (date(2026, 8, 8), True, date(2026, 9, 30)),
    ]
    assert of["R3"][AS_OF].to_list() == [date(2026, 8, 8)]


def test_the_last_day_allowed_may_be_a_reference_date() -> None:
    day = day_number(date(2026, 8, 8))
    assert reference_days(day)[-1] == day
    assert reference_days(day - 1)[-1] == day_number(date(2026, 7, 13))


def test_without_a_start_a_record_began_with_its_first_row() -> None:
    clients = [client(1, since=None), client(2, since=None), client(3)]
    rows = [bill(i, day) for i in (1, 3) for day in (date(2026, 6, 13), date(2026, 10, 1))]
    past = history(gather(asked(TODAY, firm(clients, rows))), 90)
    days = dict(past.rows.group_by(RECORD).agg(pl.col(AS_OF).min()).iter_rows())
    # Nothing at all is known of the second
    assert days == {"R1": date(2026, 7, 13), "R2": date(2024, 9, 15), "R3": date(2024, 9, 15)}


def test_the_edge_of_the_window_after_a_day() -> None:
    clients = [
        client(1, left=date(2026, 11, 1)),
        client(2, left=date(2026, 11, 2)),
        client(3, left=date(2026, 9, 3)),
    ]
    past = history(gather(asked(TODAY, firm(clients))), 60).rows.filter(pl.col(AS_OF) == date(2026, 9, 3))
    # 60 days later is the 2nd of November. Whoever left on the day is not there to ask about
    assert past.select(RECORD, OUTCOME).rows() == [("R1", True), ("R2", True)]
    past = history(gather(asked(TODAY - timedelta(days=1), firm(clients))), 59).rows
    # The same day with a window that ends one day earlier
    past = past.filter(pl.col(AS_OF) == date(2026, 9, 3))
    assert past.select(RECORD, OUTCOME).rows() == [("R1", True), ("R2", False)]


def test_after_its_newest_copy_a_table_is_read_as_of_that_copy() -> None:
    """Its rows would seem to have stopped."""
    copied = date(2026, 5, 20)
    rows = [bill(1, MARCH, paid=None), bill(1, copied), bill(1, date(2026, 5, 25))]
    past = history(gather(asked(TODAY, firm([client(1)], [(copied, [*BILLS_OF_OTHERS, *rows])]))), 30)
    since = dict(past.rows.select(AS_OF, f"{BILLS}:since").iter_rows())
    late = dict(past.rows.select(AS_OF, f"{BILLS}:late:paid:180").iter_rows())
    assert max(since) == date(2026, 10, 25)
    assert since[date(2026, 4, 1)] == late[date(2026, 4, 1)] == 31
    assert since[date(2026, 5, 23)] == since[date(2026, 10, 25)] == late[date(2026, 10, 25)] == 80


def test_of_repeated_details_the_most_complete_counts() -> None:
    rows = [
        {"ref": "DEMO-001", "tier": tier, "sites": sites} for tier, sites in (("Gold", 3), ("Silver", None))
    ]
    for given in (rows, rows[::-1]):
        assert facts(firm([client(1)], details=given))[f"{DETAILS}:lookup:tier"] == ["Gold"]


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
    # A "no" can still become a "yes"
    assert everyone(given)[RECORD].to_list() == ["R2", "R3"]


def test_yes_or_no_without_a_day_is_not_dated() -> None:
    outcome = {"kind": "yes_no", "column": "renews", "at": None}
    columns = [{"name": c.name, "use": "role" if c.name == "renews" else c.use} for c in data_map().columns]
    clients = [client(1, renews=True), client(2)]
    past = history(gather(asked(TODAY, firm(clients), map=data_map(outcome=outcome, columns=columns))), 30)
    assert past.rows.select(RECORD, AS_OF, OUTCOME).rows() == [("R1", TODAY, True)]
    assert not past.dated
    # Rows from after the outcome cannot be told from the others, so tables with dates say nothing
    assert not [f.key for f in past.facts if f.key.startswith((BILLS, CALLS))]
