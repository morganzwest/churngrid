"""What each column holds, worked out from what is in it."""

import json
import random
from pathlib import Path
from typing import Any

import pyarrow as pa
import pytest
from files import Read

from churngrid_reader import profile
from churngrid_reader.profile import Profile

MESSY = json.loads((Path(__file__).parent / "messy.json").read_text("utf-8"))


def look(columns: dict[str, list[str | None]], size: int = 1000) -> dict[str, dict[str, Any]]:
    made = Profile()
    for batch in pa.table({name: pa.array(values, pa.string()) for name, values in columns.items()}).to_batches(size):
        made.add(batch)
    return {column["name"]: column for column in made.result()["columns"]}


def one(values: list[str | None], name: str = "thing") -> dict[str, Any]:
    return look({name: values})[name]


@pytest.mark.parametrize("table", MESSY)
def test_the_messy_sample_is_understood_as_in_the_prototype(table: str) -> None:
    """`messy.json` is a piece of the prototype's made-up company, with what the prototype says about each column."""
    made = Profile()
    for batch in Read(MESSY[table]["csv"].encode()).tables[None].to_batches():
        made.add(batch)
    found = {c["name"]: [c["type"], c["blank"], c["distinct"]] for c in made.result()["columns"]}
    assert found == MESSY[table]["types"]


def test_nineteen_in_twenty_must_fit() -> None:
    good = [str(i * 7) for i in range(95)]
    fits = one([*good, *["n/a"] * 5])
    assert (fits["type"], fits["misfits"], fits["misfit_examples"]) == ("number", 5, ["n/a"])
    assert one([*good, *[f"n/a {i}" for i in range(6)]])["type"] == "text"


def test_one_value_anywhere_settles_which_way_round_dates_are() -> None:
    unclear = ["03/04/2025", "05/06/2025", None] * 1000
    assert one(unclear)["writing"] == {"day_first": True}
    assert one(unclear)["assumed"] is True
    month = one([*unclear, "04/28/2025"])
    assert (month["writing"], month["assumed"]) == ({"day_first": False}, False)
    assert (month["low"], month["high"]) == ("2025-03-04", "2025-05-06")
    assert one([*unclear, "28/04/2025"])["assumed"] is False
    assert one(["2025-04-03", "2025-06-05"])["writing"] == {}


def test_a_value_that_settles_it_counts_even_when_it_is_not_in_the_sample(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile, "LOOK_AT", 100)
    values: list[str | None] = ["03/04/2025"] * 5000
    values[4097] = "04/28/2025"
    assert one(values)["writing"] == {"day_first": False}


def test_the_sample_is_spread_over_the_whole_table(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile, "LOOK_AT", 1000)
    # Words only in the second half, which the first thousand rows would never show
    column = one([*[str(i) for i in range(20_000)], *[f"word {i}" for i in range(20_000)]])
    assert column["type"] == "text"
    made = Profile()
    for i in range(0, 40_000, 777):
        made.add(pa.record_batch({"n": pa.array([str(j) for j in range(i, min(i + 777, 40_000))])}))
    kept = [int(v) for v in pa.concat_tables(made._kept)["n"].to_pylist()]
    assert kept == list(range(0, 40_000, kept[1]))
    assert 500 <= len(kept) <= 1000


def test_codes_are_not_numbers() -> None:
    assert one([f"00{i}" for i in range(100, 400)], "client_no")["type"] == "id"
    assert one([str(i) for i in range(100, 400)], "hs_object_id")["type"] == "id"
    assert one([str(i) for i in range(100, 400)], "seats")["type"] == "number"
    assert one([f"0{i % 7}" for i in range(400)], "branch")["type"] == "category"


def test_an_id_that_repeats_is_still_an_id() -> None:
    """Otherwise the client of each invoice would be averaged, or be a category with hundreds of values."""
    for name in ("client_id", "Client ID", "clientId", "Accounts Ref"):
        assert one([str(1000 + i % 90) for i in range(3000)], name)["type"] == "id"
    assert one([f"HB-{1000 + i % 90}" for i in range(3000)], "Account")["type"] == "id"
    assert one([f"HB-{1000 + i % 90}/{i % 3}" for i in range(3000)])["type"] == "id"
    # Few of them, or not written like a code
    assert one([str(i % 9) for i in range(3000)], "branch_id")["type"] == "number"
    assert one([f"SO{i % 12}" for i in range(3000)])["type"] == "category"
    assert one([f"Plan {i % 90}" for i in range(3000)])["type"] == "category"
    assert one([f"{i % 90}.50" for i in range(3000)], "paid")["type"] == "number"


def test_numbers_given_out_one_by_one_are_ids() -> None:
    assert one([str(61_200 + i) for i in range(300)], "Ticket")["type"] == "id"
    assert one([str(61_200 + i // 2) for i in range(300)], "Order")["type"] == "number"


def test_a_rare_two_makes_it_a_count() -> None:
    assert one([*["0", "1"] * 50, "2"])["type"] == "number"
    found = one([*["Yes", "No"] * 50, "n/k"])
    assert (found["type"], found["misfits"]) == ("yes_no", 1)


def test_a_rare_third_answer_is_not_thrown_away() -> None:
    left = ["active", "left"] * 100
    assert one([*left, *["notice"] * 3], "status")["type"] == "category"
    found = one([*left, *["Unknown"] * 3], "status")
    assert (found["type"], found["misfits"]) == ("yes_no", 3)


def test_numbers_as_much_of_europe_writes_them() -> None:
    found = one(["1.234,50", "12,00", "7.000", None] * 50, "fee")
    assert (found["type"], found["writing"], found["low"], found["high"]) == (
        "number",
        {"comma_decimal": True},
        "12",
        "7000",
    )
    assert one(["1,234", "2,500"] * 50)["high"] == "2500"


def test_dates_left_as_numbers_by_a_spreadsheet() -> None:
    days = [str(45000 + i) for i in range(300)]
    assert (one(days, "start_date")["type"], one(days, "start_date")["low"]) == ("date", "2023-03-15")
    assert one(days, "revenue")["type"] == "number"


def test_blank_columns_and_columns_that_come_late() -> None:
    made = Profile()
    made.add(pa.record_batch({"a": pa.array(["1", None]), "b": pa.array([None, None], pa.string())}))
    made.add(pa.record_batch({"a": pa.array(["2"]), "b": pa.array([None], pa.string()), "c": pa.array(["x"])}))
    found = {c["name"]: c for c in made.result()["columns"]}
    assert (found["b"]["type"], found["b"]["blank"]) == ("empty", 3)
    assert (found["c"]["blank"], found["a"]["blank"]) == (2, 1)
    assert made.result()["first_rows"] == [["1", None, None], [None, None, None], ["2", None, "x"]]


def test_stops_counting_different_values_at_a_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile, "COUNTED", 500)
    found = one([f"n{i}" for i in range(5000)])
    assert (found["distinct"], found["more"], found["unique"]) == (500, True, True)


def card(start: str) -> str:
    """A made-up number with the right last digit."""
    body = start + "".join(random.choices("0123456789", k=15 - len(start)))
    total = sum(d if i % 2 else (d * 2 - 9 * (d > 4)) for i, d in enumerate(map(int, reversed(body))))
    return body + str(-total % 10)


@pytest.mark.parametrize(
    ("name", "values", "flag"),
    [
        ("contact", [f"person{i}@firm{i}.example" for i in range(50)], "email"),
        ("contact", [None, "n/a", "x"] * 30 + ["a@b.example"] * 40, "email"),
        ("details", [f"020 7946 0{i:03}" for i in range(50)], "phone"),
        ("details", [f"+44 (0)20 7946 0{i:03}" for i in range(50)], "phone"),
        ("mobile", ["unknown"] * 50, "phone"),
        ("mobilephone", [f"(555) 123-4{i:03}" for i in range(50)], "phone"),
        ("hs_full_name_or_email", [f"Sam Example {i}" for i in range(50)], "person"),
        ("others", [f"a{i}@firm.example;b{i}@firm.example" for i in range(50)], "email"),
        ("ref", [f"QQ 12 34 {i} C".replace("QQ", "AB") for i in range(10, 60)], "national_insurance"),
        ("ref", [card("4") for _ in range(50)], "card"),
        ("where", [f"LS{i} 1AB" for i in range(1, 30)], "address"),
        ("contact_name", ["Sam Ashdown", "Jo Carrow"] * 9, "person"),
        ("date_of_birth", ["1980-01-02"] * 9, "birth"),
        # Not contact details, however much they look like it
        ("company_number", [f"0{1234567 + i}" for i in range(50)], None),
        ("client_name", ["Aldermere Dental", "Brightwick Legal"] * 20, None),
        ("order_number", [str(4_000_000_000_000_000 + i * 7919) for i in range(200)], None),
        ("account_manager", ["Priya Nand", "Tom Ashdown"] * 20, None),
        ("phone_calls", [str(i % 9) for i in range(50)], None),
        ("ip_address_count", ["1", "2"] * 20, None),
        ("note", ["Please write to sam@firm.example about the invoice, thank you"] * 20, None),
    ],
)
def test_contact_details_and_secret_numbers_are_flagged(name: str, values: list[str | None], flag: str | None) -> None:
    assert one(values, name)["flag"] == flag


def test_secret_numbers_are_not_shown_in_the_preview() -> None:
    numbers = [card("4") for _ in range(20)]
    made = Profile()
    made.add(pa.record_batch({"paid_with": pa.array(numbers)}))
    found = json.dumps(made.result(), ensure_ascii=False)
    assert not any(number in found for number in numbers)
    assert f"•••• {numbers[0][-4:]}" in found
