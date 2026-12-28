"""What Companies House says, as of any day (FR-57). Every company here is made up."""

import json
from datetime import date, timedelta
from types import SimpleNamespace
from typing import Any

import polars as pl
import pytest
from churngrid_contract.models import CompanyAnswer, OneRecord
from firm import CLIENTS, SHAPES, STEPS, asked, data_map, recipe
from test_records import JUNE, MARCH, TODAY, client, facts, firm

from churngrid_engine.prepare import facts_of_one, gather

DAY = timedelta(days=1)
AGE, OVERDUE = "company:age", "company:overdue"
ASKED = recipe([*STEPS, {"kind": "companies", "column": "ref"}])


def answer(number: str = "DEMO-001", late: Any = (), **more: Any) -> CompanyAnswer:
    given = {"created": "2016-12-01", "closed": None, "from": "2016-12-01", "until": None, **more}
    times = [{"from": str(a), "until": b and str(b)} for a, b in late]
    return CompanyAnswer.model_validate_json(json.dumps({"number": number, "late": times, **given}))


def told(answers: list[CompanyAnswer], *days: date, clients: Any = None) -> dict[str, list[Any]]:
    return facts(firm(clients or [client(1)]), *days, recipe=ASKED, companies=answers)


def test_accounts_are_judged_as_they_stood_on_the_day() -> None:
    late = [(MARCH, JUNE), (date(2026, 10, 1), None)]
    days = [MARCH - DAY, MARCH, JUNE, JUNE + DAY, date(2026, 9, 30), date(2026, 10, 1), TODAY]
    assert told([answer(late=late)], *days)[OVERDUE] == [0, 1, 1, 0, 0, 1, 1]


def test_days_that_the_register_cannot_speak_for_are_unknown() -> None:
    given = answer(**{"from": str(MARCH), "until": str(JUNE)})
    assert told([given], MARCH - DAY, MARCH, JUNE, JUNE + DAY)[OVERDUE] == [None, 0, 0, None]
    # Such as a charity that files its accounts elsewhere
    assert told([answer(**{"from": None})])[OVERDUE] == [None]


def test_a_company_is_as_old_as_it_was_on_the_day_and_stops_when_it_closes() -> None:
    made = told([answer(closed="2026-06-01")], date(2016, 11, 30), date(2016, 12, 1), JUNE, TODAY)[AGE]
    assert made[:2] == [None, 0]
    assert made[2] == made[3] == pytest.approx(9.5, abs=0.01)


def test_each_record_has_its_own_company_and_one_without_an_answer_none() -> None:
    clients = [client(1), client(2), client(3, ref=None), client(4, ref=" DEMO-001 ")]
    answers = [answer("DEMO-009", late=[(MARCH, None)]), answer(late=[(MARCH, None)])]
    made = told(answers, clients=clients)
    assert made[OVERDUE] == [1, None, None, 1]
    assert [age is None for age in made[AGE]] == [False, True, True, False]
    # Nobody was asked, or the service is down
    assert told([], clients=clients)[OVERDUE] == [None] * 4


def test_a_number_that_is_blanked_or_filled_in_later_does_not_say_who_left() -> None:
    late = [answer(late=[(MARCH, JUNE)])]
    # Blanked once the client has left
    left = [(MARCH, [client(1)]), (JUNE, [client(1, ref=None)])]
    assert told(late, JUNE, TODAY, clients=left)[OVERDUE] == [1, None]
    # Filled in after some had left already, so nobody has it before that day
    filled = [(MARCH, [client(1, ref=None), client(2, ref=None)]), (JUNE + DAY, [client(1)])]
    assert told(late, JUNE, clients=filled)[OVERDUE] == [None]
    ready = gather(asked(TODAY, firm(filled), recipe=ASKED, companies=late))
    known = {f.key: f.known_from for f in ready.facts if f.key in (AGE, OVERDUE)}
    assert known == {AGE: JUNE + DAY, OVERDUE: JUNE + DAY}


def test_a_column_that_is_left_out_is_not_asked_about() -> None:
    uses = [{"name": c.name, "use": "after" if c.name == "ref" else c.use} for c in data_map().columns]
    made = facts(firm([client(1)]), recipe=ASKED, map=data_map(columns=uses), companies=[answer()])
    assert AGE not in made


def test_one_record_brings_its_own_answer() -> None:
    name, types = SHAPES[CLIENTS]
    columns = [SimpleNamespace(name=n, type=t) for n, t in types.items()]
    shape = SimpleNamespace(table=CLIENTS, name=name, columns=columns)
    only = recipe([{"kind": "companies", "column": "ref"}])
    record = {"ref": "DEMO-001", "since": "2020-01-01"}
    for given, wanted in ([answer(late=[(MARCH, None)])], 1.0), ([], None):
        one = OneRecord(record_id="R1", record=record, related=[], companies=given)
        made, _ = facts_of_one(data_map(joins=[]), only, [shape], one, TODAY, [])
        assert made.rows[OVERDUE].to_list() == [wanted]
        assert made.rows[OVERDUE].dtype == pl.Float64
