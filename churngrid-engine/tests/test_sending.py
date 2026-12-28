"""One record that somebody sends (FR-80, FR-81, FR-119)."""

from datetime import date, timedelta
from typing import Any

import pytest
from churngrid_contract.models import OneRecord
from firm import BILLS, CALLS, CLIENTS, DETAILS, Row, alone, asked, data_map, recipe, shapes

from churngrid_engine.prepare import RecordRefusedError, facts_of_one, gather

TODAY = date(2026, 12, 1)
CLIENT: Row = {
    "id": "R1",
    "name": "Firm 1",
    "ref": "DEMO-1",
    "sector": "tech",
    "staff": 8,
    "since": date(2025, 12, 1),
    "months": 12,
    "fee": 100,
    "renews": True,
}
TABLES = shapes(gather(asked(TODAY, {t: [(TODAY, [])] for t in (CLIENTS, BILLS, DETAILS, CALLS)})))


def send(record: Row, related: Any = None, **more: Any) -> tuple[dict[str, Any], list[str]]:
    one = alone({**CLIENT, **record}, related or {}, **more)
    facts, warnings = facts_of_one(data_map(), recipe(), TABLES, one, TODAY)
    return facts.rows.row(0, named=True), [warning.message for warning in warnings]


def refused(one: OneRecord) -> list[tuple[str, str]]:
    with pytest.raises(RecordRefusedError) as caught:
        facts_of_one(data_map(), recipe(), TABLES, one, TODAY)
    return caught.value.errors


def test_a_whole_record() -> None:
    bills = [{"ref": "anything", "sent": TODAY - timedelta(days=n), "amount": 4} for n in (0, 5, 100)]
    details = [{"tier": "Gold", "sites": 2, "debit": False}]
    facts, warnings = send({}, {BILLS: bills, DETAILS: details, CALLS: []})
    assert facts["column:sector"] == "Technology"
    # What is sent together belongs together, whatever its ID says. Today is not before today
    assert (facts[f"{BILLS}:count:90"], facts[f"{BILLS}:trend:90"]) == (1, 0)
    assert facts[f"{DETAILS}:lookup:tier"] == "Gold"
    assert facts[f"{DETAILS}:lookup:debit"] == 0
    assert facts[f"{CALLS}:count:30"] == 0
    assert warnings == ["No calls were sent, so facts about them count as none."]


def test_what_is_missing_is_unknown_and_said() -> None:
    facts, warnings = send({"staff": None, "sector": None}, unmatched=[CALLS])
    assert facts["column:staff"] is facts["ratio:fee/staff"] is facts["column:sector"] is None
    assert facts[f"{BILLS}:count:90"] == 0
    assert facts[f"{CALLS}:count:30"] is None
    assert set(warnings) == {
        "Sector is missing. The model treats it as unknown.",
        "Staff is missing. The model treats it as unknown.",
        "No bills were sent, so facts about them count as none.",
        "Nothing was sent for details, so those facts are unknown.",
        "Nobody has said which calls belong to this record, so facts about them are unknown.",
    }


def test_a_record_with_an_outcome_is_scored_with_a_warning() -> None:
    _, warnings = send({"left": date(2026, 11, 1)})
    assert "The outcome of this record is known already." in warnings
    _, warnings = send({"left": date(2027, 1, 1)})
    assert "The outcome of this record is known already." not in warnings


def test_a_record_that_makes_no_sense_is_refused_with_every_reason() -> None:
    one = OneRecord.model_validate(
        {
            "record_id": "R1",
            "record": {
                "staff": -1,
                "fee": "12 pounds",
                "since": "2027-01-01",
                "renews": "yes",
                "colour": "red",
                "sector": True,
                "left": "31/12/2026",
            },
            "related": [
                {"table": BILLS, "rows": [{"sent": "2026-11-01"}, {"sent": 5, "amount": True}]},
                {"table": f"tbl_{'0' * 25}9", "rows": []},
            ],
        }
    )
    assert sorted(refused(one)) == [
        ("amount", "Bills row 2: Enter a number."),
        ("colour", "Not a column in the data map."),
        ("fee", "Enter a number."),
        ("left", "Enter a date such as 2025-03-14."),
        ("renews", "Enter yes or no."),
        ("sector", "Enter text."),
        ("sent", "Bills row 2: Enter a date such as 2025-03-14."),
        ("since", "This date is in the future."),
        ("staff", "This cannot be below zero."),
        (f"tbl_{'0' * 25}9", "This table is not in the data map."),
    ]


def test_numbers_that_are_text() -> None:
    facts, _ = send({"sector": 451.0, "fee": 1e300})
    assert (facts["column:sector"], facts["column:fee"]) == ("451", 1e300)


def test_the_id_that_was_asked_about_counts() -> None:
    """The record may say another, or none."""
    one = alone(CLIENT, {}).model_copy(update={"record_id": "R7"})
    facts, _ = facts_of_one(data_map(), recipe(), TABLES, one, TODAY)
    assert facts.rows["record_id"].to_list() == ["R7"]
