"""Numbers, dates, and yes or no, tried with values nobody thought of."""

import datetime as dt

import pyarrow as pa
import pytest
from hypothesis import given
from hypothesis import strategies as st

from churngrid_reader.values import dates as read_dates
from churngrid_reader.values import day_or_month, numbers, yes_no

DAYS = st.dates(dt.date(1970, 1, 1), dt.date(2069, 12, 31))


def one(read, value: str, **how: bool):
    return read(pa.array([value], pa.string()), **how).to_pylist()[0]


@pytest.mark.parametrize(
    ("text", "value"),
    [
        *(("12", 12), ("-3.5", -3.5), ("£1,234.50", 1234.5), ("- £5", -5), ("-£5", -5), ("$ 12", 12), ("12%", 12)),
        *(("(300)", -300), ("(£1,200)", -1200), ("1 234", 1234), ("1\u00a0234,00", None), ("0", 0), ("0.5", 0.5)),
        *((".5", 0.5), ("+7", 7), (" 8 ", 8), ("1'234", 1234), ("1,234,567.891", 1234567.891)),
        # Codes, telephone numbers and slips of the finger
        *(("00123", None), ("+44 207 946 000", None), ("1,23", None), ("12,34,567", None), ("1.2.3", None), ("", None)),
        *(("1e5", None), ("nan", None), ("inf", None), ("-", None), ("12345678901234567", None), ("0,123", None)),
        *(("12 apples", None), ("١٢", None), ("()", None), ("%", None), (".", None)),
    ],
)
def test_what_is_a_number(text: str, value: float | None) -> None:
    assert one(numbers, text) == value


@pytest.mark.parametrize(
    ("text", "value"),
    [("1.234,56", 1234.56), ("0,5", 0.5), ("€ 12,00", 12), ("1.234", 1234), ("12.5", None), ("1 234,5", 1234.5)],
)
def test_numbers_with_a_comma_for_the_point(text: str, value: float | None) -> None:
    assert one(numbers, text, comma_decimal=True) == value


@pytest.mark.parametrize(
    ("text", "day"),
    [
        *(("2025-04-03", "2025-04-03"), ("2025-04-03T23:59:59.999+05:30", "2025-04-03"), ("2025/4/3", "2025-04-03")),
        *(("03/04/2025", "2025-04-03"), ("3.4.25", "2025-04-03"), ("03-04-2025 14:30", "2025-04-03")),
        *(("3 Apr 2025", "2025-04-03"), ("3rd April 2025", "2025-04-03"), ("Thursday, 3 April 2025", "2025-04-03")),
        *(("April 3, 2025", "2025-04-03"), ("03-Apr-25", "2025-04-03"), ("20250403", "2025-04-03")),
        *(("3/4/2025 2:05 PM", "2025-04-03"), ("2025-04-03 02:05:00", "2025-04-03"), ("1/1/70", "1970-01-01")),
        *(("29/02/2024", "2024-02-29"), ("29/02/2023", None), ("31/04/2025", None), ("00/01/2025", None)),
        *(("2025-13-01", None), ("3 Marvellous 2025", None), ("3 Mayor 2025", None), ("1850-01-01", None)),
        *(("45292", None), ("2025", None), ("12:30", None), ("1.2.3.4", None), ("2025-04-03 to 2025-05-01", None)),
    ],
)
def test_what_is_a_date(text: str, day: str | None) -> None:
    found = one(read_dates, text)
    assert (found and found.isoformat()) == day


def test_the_month_can_come_first() -> None:
    assert one(read_dates, "03/04/2025", day_first=False) == dt.date(2025, 3, 4)
    assert one(read_dates, "25/04/2025", day_first=False) is None


def test_days_as_a_spreadsheet_counts_them() -> None:
    assert one(read_dates, "45292", serial=True) == dt.date(2024, 1, 1)
    assert one(read_dates, "45292.75", serial=True) == dt.date(2024, 1, 1)
    assert one(read_dates, "2024-01-01", serial=True) == dt.date(2024, 1, 1)


def test_which_way_round_is_counted() -> None:
    assert day_or_month(pa.array(["1/2/2025", "13/2/2025", "2/14/2025", "2025-01-02", None])) == (3, 1, 1)


def test_yes_and_no() -> None:
    answers = yes_no(pa.array(["Yes", " no ", "TRUE", "0", "Churned", "maybe", "", None]))
    assert answers.to_pylist() == [True, False, True, False, True, None, None, None]


@given(st.lists(st.one_of(st.none(), DAYS), min_size=1, max_size=30), st.sampled_from(["iso", "day", "month", "named"]))
def test_every_day_is_read_as_it_was_written(days: list[dt.date | None], how: str) -> None:
    pattern = {"iso": "%Y-%m-%d", "day": "%d/%m/%Y", "month": "%m/%d/%Y", "named": "%d %B %Y"}[how]
    texts = pa.array([day and day.strftime(pattern) for day in days], pa.string())
    assert read_dates(texts, day_first=how != "month").to_pylist() == days


@given(st.lists(st.decimals(-(10**9), 10**9, allow_nan=False, allow_infinity=False, places=2), min_size=1, max_size=30))
def test_every_amount_is_read_as_it_was_written(amounts) -> None:
    exact = [float(a) for a in amounts]
    assert numbers(pa.array([f"{a:,.2f}" for a in amounts])).to_pylist() == exact
    assert numbers(pa.array([f"{a:.2f}" for a in amounts])).to_pylist() == exact
    swapped = [f"{a:,.2f}".translate(str.maketrans(",.", ".,")) for a in amounts]
    assert numbers(pa.array(swapped), comma_decimal=True).to_pylist() == exact


@given(st.lists(st.text(max_size=40), min_size=1, max_size=40))
def test_any_text_at_all_is_a_value_or_blank(texts: list[str]) -> None:
    held = pa.array([t.encode("utf-8", "replace").decode() for t in texts], pa.string())
    for made in (
        numbers(held),
        numbers(held, comma_decimal=True),
        read_dates(held),
        read_dates(held, False, True),
        yes_no(held),
    ):
        assert len(made) == len(texts)
