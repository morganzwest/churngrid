"""Which record a row of another table belongs to: by an ID that both hold (FR-52, FR-114), or by a name that
a person approved (FR-116). A wrong match gives one record the history of another, so nothing here ever
guesses."""

import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

import polars as pl
from churngrid_contract.models import Link

from churngrid_engine.facts import RECORD

VALUE = "value"
# As in the contract. What is longer is some text that got into the column
LONGEST_ID = 200
_CARRIES_CASE = re.compile(r"(?:[A-Za-z0-9]{15}|[A-Za-z0-9]{18})")
_BETWEEN = re.compile(r"[\W_]+")
_ZEROS = re.compile(r"(^|[^0-9])0+(?=[0-9])")
# Written where there is no ID. Whoever had one of these as their own would get the rows of all without one
_NO_ID = ("n/a", "#n/a", "na", "n.a.", "n/k", "none", "nil", "null", "unknown", "not known", "tbc", "tba")


def tidy_id(text: str) -> str:
    """Without capitals, leading zeros, spaces and punctuation. 1-23 and 12-3 stay different."""
    if len(text) > LONGEST_ID or (
        _CARRIES_CASE.fullmatch(text)
        and re.search("[a-z]", text)
        and re.search("[A-Z]", text)
        and re.search("[0-9]", text)
    ):
        return text
    plain = unicodedata.normalize("NFKC", text).lower()

    def gap(found: re.Match[str]) -> str:
        before, after = plain[max(0, found.start() - 1) : found.start()], plain[found.end() : found.end() + 1]
        return "-" if before in _DIGITS and after in _DIGITS else ""

    return _ZEROS.sub(r"\1", _BETWEEN.sub(gap, plain)) or text


_DIGITS = frozenset("0123456789")


@dataclass(frozen=True)
class Match:
    """What each different value of the joined column leads to."""

    # VALUE, RECORD (null when it leads to none) and `tidied`: whether it was found only once tidied
    values: pl.DataFrame
    # Records with an ID of their own. For all others it is unknown whether they have rows, until one turns up
    # (FR-118)
    known: pl.Series
    # IDs of the main table that belong to several records, and that would be the same as another once tidied
    shared: int = 0
    clashing: int = 0


def is_id(text: pl.Expr) -> pl.Expr:
    return text.str.contains(r"[\p{L}\p{N}]") & ~text.str.to_lowercase().is_in(_NO_ID)


def match_ids(main: Sequence[pl.DataFrame], values: pl.Series, tidy: bool) -> Match:
    """`main` has RECORD and VALUE for every row of the main table, one frame for each copy.

    The newest copy says whose an ID is. An ID that only an older copy has still belongs to the record it had
    then, so that it does not pass to another one that looks like it."""
    copies = [frame.drop_nulls().filter(is_id(pl.col(VALUE))).unique() for frame in main]
    newest = copies[-1]
    older = pl.concat(copies).unique().join(newest, on=VALUE, how="anti")
    pairs = pl.concat([newest, older])
    owners = pairs.group_by(VALUE).agg(pl.col(RECORD).min(), owners=pl.len())
    exact = owners.with_columns(pl.when(pl.col("owners") == 1).then(RECORD).alias(RECORD))
    different = values.drop_nulls().unique().to_frame(VALUE)
    found = different.join(exact, on=VALUE, how="left")
    clashing, loose = _tidied(dict(exact.select(VALUE, RECORD).iter_rows())) if tidy else (0, {})
    # An ID that is there as written is never looked for in any other way, even when it belongs to two
    left = found.filter(pl.col("owners").is_null(), is_id(pl.col(VALUE)))[VALUE].to_list() if tidy else []
    more = {value: record for value in left if (record := loose.get(tidy_id(value))) is not None}
    if more:
        tidied = pl.DataFrame({VALUE: list(more), "again": list(more.values())}, schema=_AGAIN)
        found = found.join(tidied, on=VALUE, how="left")
    else:
        found = found.with_columns(pl.lit(None, pl.String).alias("again"))
    return Match(
        found.select(
            VALUE, pl.coalesce(RECORD, "again").alias(RECORD), pl.col("again").is_not_null().alias("tidied")
        ),
        newest.join(exact, on=[VALUE, RECORD], how="semi")[RECORD].unique(),
        shared=int((exact["owners"] > 1).sum()),
        clashing=clashing,
    )


_AGAIN = {VALUE: pl.String(), "again": pl.String()}


def _tidied(exact: Mapping[str, str | None]) -> tuple[int, dict[str, str]]:
    """Tidied IDs that lead to one record, and how many IDs would be the same as another. Those match only as
    written."""
    groups: dict[str, list[str | None]] = {}
    for value, record in exact.items():
        groups.setdefault(tidy_id(value), []).append(record)
    alone = {tidy: records[0] for tidy, records in groups.items() if len(set(records)) == 1}
    clashing = sum(len(records) for records in groups.values() if len(set(records)) > 1)
    return clashing, {tidy: record for tidy, record in alone.items() if record is not None}


def match_names(records: pl.Series, values: pl.Series, links: Iterable[Link]) -> Match:
    """Only what a person has linked, for one exact spelling each."""
    to: dict[str, str | None] = {}
    for link in links:
        name = link.name.strip()
        # Linked to two, it belongs to neither
        to[name] = link.record if to.get(name, link.record) == link.record else None
    schema = {VALUE: pl.String(), RECORD: pl.String()}
    linked = pl.DataFrame({VALUE: list(to), RECORD: list(to.values())}, schema=schema).join(
        records.unique().to_frame(RECORD), on=RECORD, how="semi"
    )
    found = values.drop_nulls().unique().to_frame(VALUE).join(linked, on=VALUE, how="left")
    return Match(found.with_columns(tidied=pl.lit(False)), records.clear())
