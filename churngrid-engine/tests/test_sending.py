"""One record that somebody sends (FR-80, FR-81, FR-119)."""

from datetime import date, timedelta
from typing import Any

import pytest
from churngrid_contract.models import OneRecord
from firm import BILLS, CALLS, CLIENTS, DETAILS, Row, alone, asked, data_map, recipe, shapes

from churngrid_engine.facts import RECORD
from churngrid_engine.prepare import RecordRefusedError, facts_of_one, facts_of_some, gather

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


def send(
    record: Row, related: Any = None, learned: Any = (), **more: Any
) -> tuple[dict[str, Any], list[str]]:
    one = alone({**CLIENT, **record}, related or {}, **more)
    facts, warnings = facts_of_one(data_map(), recipe(), TABLES, one, TODAY, learned)
    return facts.rows.row(0, named=True), [warning.message for warning in warnings]


def refused(one: OneRecord) -> list[tuple[str, str]]:
    with pytest.raises(RecordRefusedError) as caught:
        facts_of_one(data_map(), recipe(), TABLES, one, TODAY, ())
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
    assert facts[f"{CALLS}:count:30"] is None
    assert warnings == [
        "No calls were sent. Which are theirs is told by name, so facts about them are unknown."
    ]
    assert send({}, {CALLS: [{"on": TODAY - timedelta(days=40), "minutes": 1}]})[0][f"{CALLS}:count:30"] == 0


@pytest.mark.parametrize("ref", ["", "N/A", "none", "-"])
def test_what_stands_where_there_is_no_id_is_no_id(ref: str) -> None:
    facts, warnings = send({"ref": ref})
    assert facts[f"{BILLS}:count:90"] is None
    assert "Ref is missing, so facts about bills are unknown." in warnings


def test_a_number_that_lost_its_last_digits_is_no_id() -> None:
    one = OneRecord.model_validate(
        {"record_id": "R1", "record": {"ref": 2**70, "sector": 1e17}, "related": []}
    )
    said = "Send this as text. A number this long loses its last digits."
    assert sorted(refused(one)) == [("ref", said), ("sector", said)]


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
    assert "The outcome of this record has happened already." in warnings
    _, warnings = send({"left": date(2027, 1, 1)})
    assert "The outcome of this record has happened already." not in warnings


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
    facts, _ = facts_of_one(data_map(), recipe(), TABLES, one, TODAY, ())
    assert facts.rows["record_id"].to_list() == ["R7"]
    assert refused(one.model_copy(update={"record_id": " "})) == [("id", "Enter an ID.")]


def test_an_empty_text_is_a_blank_in_every_column() -> None:
    facts, warnings = send({"sector": "", "staff": "", "since": "", "renews": ""})
    assert {facts[f"column:{c}"] for c in ("sector", "staff", "renews")} == {None}
    assert facts["tenure"] is facts["renewal"] is None
    assert "Since is missing. The model treats it as unknown." in warnings


@pytest.mark.parametrize(
    "day", ["2025-3-14", "2025-03-14T10:00", "20250314", "14/03/2025", "2025-02-30", "0001-01-01"]
)
def test_a_day_is_written_in_one_way(day: str) -> None:
    one = alone(CLIENT, {}).model_copy(update={"record": {"since": day}})
    assert refused(one) == [("since", "Enter a date such as 2025-03-14.")]


def test_one_table_may_come_in_parts() -> None:
    rows = [{"table": BILLS, "rows": [{"sent": str(TODAY - timedelta(days=n))}]} for n in (1, 2)]
    one = OneRecord.model_validate({"record_id": "R1", "record": {"ref": "DEMO-1"}, "related": rows})
    facts, _ = facts_of_one(data_map(), recipe(), TABLES, one, TODAY, ())
    assert facts.rows[f"{BILLS}:count:90"].to_list() == [2]


def test_a_table_that_could_not_be_matched_is_unknown_even_with_rows() -> None:
    facts, warnings = send({}, {CALLS: [{"on": TODAY - timedelta(days=1), "minutes": 3}]}, unmatched=[CALLS])
    assert facts[f"{CALLS}:count:30"] is facts[f"{CALLS}:mean:minutes:90"] is None
    assert [w for w in warnings if "calls" in w] == [
        "Nobody has said which calls belong to this record, so facts about them are unknown."
    ]


def test_without_the_id_of_a_table_its_rows_are_unknown() -> None:
    facts, warnings = send({"ref": None})
    assert facts[f"{BILLS}:count:90"] is None
    assert "Ref is missing, so facts about bills are unknown." in warnings


def test_a_stored_record_is_scored_as_it_is() -> None:
    odd = {"fee": -5, "since": TODAY + timedelta(days=9)}
    assert {field for field, _ in refused(alone({**CLIENT, **odd}, {}))} == {"fee", "since"}
    facts, _ = send(odd, stored=True)
    assert facts["column:fee"] == -5


def test_no_more_errors_than_anybody_reads() -> None:
    rows = [{"amount": "a lot"}] * 80
    one = OneRecord.model_validate(
        {"record_id": "R1", "record": {}, "related": [{"table": BILLS, "rows": rows}]}
    )
    assert len(refused(one)) == 50


def test_what_the_model_never_saw_known_stays_unknown() -> None:
    """The table began too late for a model to have learned what "none in 90 days" means."""
    ready = gather(
        asked(
            TODAY,
            {
                CLIENTS: [(TODAY, [CLIENT])],
                DETAILS: [(TODAY, [])],
                CALLS: [(TODAY, [])],
                BILLS: [(TODAY, [{"ref": "X", "sent": TODAY - timedelta(days=50)}])],
            },
        )
    )
    rows = {BILLS: [{"sent": TODAY - timedelta(days=3)}]}
    facts, _ = send({}, rows, learned=ready.facts)
    assert (facts[f"{BILLS}:count:90"], facts[f"{BILLS}:since"]) == (None, 3)
    facts, _ = send({}, rows)
    assert facts[f"{BILLS}:count:90"] == 1


def test_many_at_once_get_what_each_gets_alone() -> None:
    def bills(*days: int) -> list[Row]:
        return [{"ref": "x", "sent": TODAY - timedelta(days=n), "amount": n + 1} for n in days]

    details = [{"tier": "Gold", "sites": 2}, {"tier": "Silver", "sites": 3, "debit": True}]
    calls = [{"on": TODAY - timedelta(days=3), "minutes": 1}]
    some = [
        alone({**CLIENT, "id": "R9"}, {BILLS: bills(3, 5, 100), DETAILS: details[:1], CALLS: calls}),
        alone({**CLIENT, "id": "R2", "staff": "many"}, {BILLS: bills(1)}),
        alone({**CLIENT, "id": "R1", "ref": ""}, {BILLS: [], DETAILS: details}),
        alone({**CLIENT, "id": "R3", "staff": None}, {BILLS: bills(7)}, unmatched=[CALLS, BILLS]),
        alone({**CLIENT, "id": "R4"}, {}),
        alone({**CLIENT, "id": " "}, {}),
    ]
    facts, taken = facts_of_some(data_map(), recipe(), TABLES, some, TODAY, ())
    assert facts is not None
    assert taken.right == [0, 2, 3, 4]
    assert taken.refused == {1: refused(some[1]), 5: refused(some[5])}
    together = {row[RECORD]: row for row in facts.rows.iter_rows(named=True)}
    for place, warnings in zip(taken.right, taken.warnings, strict=True):
        own, said = facts_of_one(data_map(), recipe(), TABLES, some[place], TODAY, ())
        assert together[some[place].record_id] == own.rows.row(0, named=True)
        assert warnings == said
