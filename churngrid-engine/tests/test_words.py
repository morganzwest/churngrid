"""Spellings that are put together, and the names that facts get."""

import pytest

from churngrid_engine.prepare.steps.spellings import merged, offered
from churngrid_engine.prepare.wording import label, listed, many, one_of


@pytest.mark.parametrize(
    ("counts", "fix"),
    [
        ({"Health": 9, "health": 1, " Health.": 1}, {"health": "Health", " Health.": "Health"}),
        ({"Food & Drink": 5, "food and drink": 2}, {"food and drink": "Food & Drink"}),
        ({"Part-time": 5, "part time": 2}, {"part time": "Part-time"}),
        ({"Technology": 5, "IT": 2, "Tech": 1}, {"IT": "Technology", "Tech": "Technology"}),
        # Of two that are as frequent, the one that is not all capitals or none
        ({"RETAIL": 1, "Retail": 1, "retail": 1}, {"RETAIL": "Retail", "retail": "Retail"}),
        # These mean different things
        ({"A+": 5, "A-": 5, "A": 5}, {}),
        ({"1-10": 5, "1 10": 5, "11-50": 2}, {}),
        ({"C": 3, "C++": 3, "C#": 3}, {}),
        ({"Café": 3, "Cafe": 3}, {}),
    ],
)
def test_only_sure_spellings_are_merged(counts: dict[str, int], fix: dict[str, str]) -> None:
    assert merged(counts) == fix


def test_what_only_looks_alike_is_offered() -> None:
    counts = {"Construction": 9, "Constuction": 1, "Law": 5, "Band 10": 7, "Band 11": 2}
    assert merged(counts) == {}
    assert offered(counts, []) == {"Constuction": "Construction"}
    assert offered(counts, ["Constuction"]) == {}


@pytest.mark.parametrize(
    ("name", "said"),
    [("monthly_fee", "Monthly fee"), ("monthlyFee", "Monthly fee"), ("VAT-No", "Vat no"), ("a", "A")],
)
def test_labels(name: str, said: str) -> None:
    assert label(name) == said


def test_words() -> None:
    assert (one_of("number_of_employees"), one_of("staff_count"), one_of("sites")) == (
        "employee",
        "employee",
        "site",
    )
    assert (many(1, "row"), many(1200, "row")) == ("1 row", "1,200 rows")
    assert listed(["a", "b", "c"]) == "a, b and c"
    assert listed(["a", "b", "c", "d", "e"]) == "a, b, c and 2 more"
