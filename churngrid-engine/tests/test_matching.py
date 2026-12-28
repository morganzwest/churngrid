"""A wrong match would give one record the history of another (FR-114, FR-116, T-22)."""

import json
from pathlib import Path

import polars as pl
import pytest
from churngrid_contract.models import Link
from hypothesis import given
from hypothesis import strategies as st

from churngrid_engine.facts import RECORD
from churngrid_engine.prepare.matching import VALUE, Match, is_id, match_ids, match_names, tidy_id

# The reader counts the matches that people look at, so it has to match in the same way
AGREED = json.loads(
    (Path(__file__).parents[2] / "churngrid-app/packages/contract/src/tidy.json").read_text(encoding="utf-8")
)


def test_ids_are_compared_as_the_reader_does() -> None:
    assert [[given, tidy_id(given)] for given, _ in AGREED["ids"]] == AGREED["ids"]
    given = pl.DataFrame({VALUE: AGREED["no_ids"] + AGREED["still_ids"]})
    assert given.filter(is_id(pl.col(VALUE)))[VALUE].to_list() == AGREED["still_ids"]


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("DEMO01234", "demo 1234"),
        ("DEMO-01234", "DEMO1234"),
        ("00451", "451"),
        ("INV/0012", "inv 12"),
        ("\uff21\uff22\uff11\uff12", "ab12"),
        (" C-7 ", "c7"),
        ("A.B.C", "abc"),
    ],
)
def test_ids_that_are_the_same(one: str, other: str) -> None:
    assert tidy_id(one) == tidy_id(other)


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("1-23", "12-3"),
        ("1.5", "15"),
        ("C-100", "C-1"),
        ("10", "1"),
        ("A1", "B1"),
        # IDs of 15 and 18 signs in which capitals mean something
        ("0015g00000AbCdE", "0015g00000aBcDe"),
        ("0015g00000AbCdEAAZ", "0015g00000abcdeAAZ"),
        ("é1", "e1"),
    ],
)
def test_ids_that_are_not(one: str, other: str) -> None:
    assert tidy_id(one) != tidy_id(other)


def test_an_id_of_only_signs_stays_as_it_is() -> None:
    assert (tidy_id("--"), tidy_id("000")) == ("--", "0")


@given(st.text(min_size=1, max_size=30))
def test_tidying_twice_changes_nothing_more(text: str) -> None:
    once = tidy_id(text)
    assert once
    assert tidy_id(once) == once


type Ids = list[tuple[str | None, str | None]]


def ids(main: Ids, values: list[str | None], tidy: bool = True, older: Ids | None = None) -> Match:
    schema = {RECORD: pl.String(), VALUE: pl.String()}
    copies = [pl.DataFrame(rows, schema=schema, orient="row") for rows in (older or [], main)]
    return match_ids(copies, pl.Series(values, dtype=pl.String), tidy)


def to(match: Match) -> dict[str, str | None]:
    return dict(match.values.select(VALUE, RECORD).iter_rows())


def test_an_exact_match_comes_before_a_tidied_one() -> None:
    match = ids([("R1", "A-1"), ("R2", "B-2")], ["A-1", "a1", "b2", "c3", None])
    assert to(match) == {"A-1": "R1", "a1": "R1", "b2": "R2", "c3": None}
    assert dict(match.values.select(VALUE, "tidied").iter_rows())["a1"] is True
    assert sorted(match.known) == ["R1", "R2"]


def test_ids_that_would_become_the_same_match_only_as_written() -> None:
    match = ids([("R1", "A-1"), ("R2", "A1"), ("R3", "B1")], ["A-1", "A1", "a 1", "b1"])
    assert to(match) == {"A-1": "R1", "A1": "R2", "a 1": None, "b1": "R3"}
    assert (match.clashing, match.shared) == (2, 0)


def test_an_id_that_two_records_share_belongs_to_neither() -> None:
    match = ids([("R1", "A1"), ("R2", "A1"), ("R3", "B1"), ("R4", None)], ["A1", "a1", "B1"])
    assert to(match) == {"A1": None, "a1": None, "B1": "R3"}
    # Whether R1, R2 and R4 have any rows cannot be told
    assert (match.known.to_list(), match.shared) == (["R3"], 1)


def test_a_record_that_is_there_twice_with_one_id_is_one_record() -> None:
    assert to(ids([("R1", "A1"), ("R1", "A1")], ["A1"])) == {"A1": "R1"}


def test_without_the_step_ids_match_only_as_written() -> None:
    assert to(ids([("R1", "A-1")], ["A-1", "a1"], tidy=False)) == {"A-1": "R1", "a1": None}


@pytest.mark.parametrize("text", ["N/A", "none", "-", "Unknown", "?", "TBC"])
def test_what_is_written_where_there_is_no_id_is_no_id(text: str) -> None:
    """One client without an ID would have the rows of everybody without one."""
    match = ids([("R1", text), ("R2", "A1")], [text, "A1"])
    assert to(match) == {text: None, "A1": "R2"}
    assert match.known.to_list() == ["R2"]


def test_an_id_that_was_given_up_does_not_pass_to_one_that_looks_like_it() -> None:
    older: Ids = [("R1", "A-1")]
    match = ids([("R1", "Z9"), ("R2", "A1")], ["A-1", "A1", "Z9"], older=older)
    assert to(match) == {"A-1": "R1", "A1": "R2", "Z9": "R1"}
    # The newest copy says whose it is
    assert to(ids([("R2", "A-1")], ["A-1"], older=older)) == {"A-1": "R2"}
    # Another one that is alike keeps both as written, even when its owner is gone
    assert to(ids([("R2", "A1")], ["a 1"], older=older)) == {"a 1": None}


def test_a_name_that_was_linked_to_two_records_belongs_to_neither() -> None:
    links = [Link.model_validate({"name": n, "record": r}) for n, r in (("Rowan", "R1"), ("Rowan ", "R2"))]
    match = match_names(pl.Series(["R1", "R2"]), pl.Series(["Rowan"]), links)
    assert (to(match), len(match.known)) == ({"Rowan": None}, 0)


def test_a_name_matches_only_as_a_person_approved_it() -> None:
    links = [
        Link.model_validate(x)
        for x in ({"name": "Rowan Ltd", "record": "R1"}, {"name": "Gone", "record": "R9"})
    ]
    match = match_names(
        pl.Series(["R1", "R2"]), pl.Series(["Rowan Ltd", "ROWAN LTD", "Rowan", "Gone", None]), links
    )
    assert to(match) == {"Rowan Ltd": "R1", "ROWAN LTD": None, "Rowan": None, "Gone": None}
    # Everybody else is not known to have none (FR-118)
    # Whose rows there are is known once a row turns up, and not from the name alone
    assert match.known.is_empty()
