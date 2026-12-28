"""Which record a row of another table belongs to: by an ID that both hold (FR-52, FR-114), or by a name that
a person approved (FR-116). A wrong match gives one record the history of another, so nothing here ever
guesses."""

import re
import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

import polars as pl
from churngrid_contract.models import Link

from churngrid_engine.facts import RECORD

VALUE = "value"
_CARRIES_CASE = re.compile(r"(?:[A-Za-z0-9]{15}|[A-Za-z0-9]{18})")
_BETWEEN = re.compile(r"[\W_]+")
_ZEROS = re.compile(r"(^|[^0-9])0+(?=[0-9])")


def tidy_id(text: str) -> str:
    """Without capitals, leading zeros, spaces and punctuation. 1-23 and 12-3 stay different."""
    if (
        _CARRIES_CASE.fullmatch(text)
        and re.search("[a-z]", text)
        and re.search("[A-Z]", text)
        and re.search("[0-9]", text)
    ):
        return text
    plain = unicodedata.normalize("NFKC", text).lower()

    def gap(found: re.Match[str]) -> str:
        before, after = plain[: found.start()][-1:], plain[found.end() :][:1]
        return "-" if before in _DIGITS and after in _DIGITS else ""

    return _ZEROS.sub(r"\1", _BETWEEN.sub(gap, plain)) or text


_DIGITS = frozenset("0123456789")


@dataclass(frozen=True)
class Match:
    """What each different value of the joined column leads to."""

    # VALUE, RECORD (null when it leads to none) and `tidied`: whether it was found only once tidied
    values: pl.DataFrame
    # Records whose rows can be told. For all others it is unknown whether they have any (FR-118)
    known: pl.Series
    # IDs of the main table that belong to several records, and that would be the same as another once tidied
    shared: int = 0
    clashing: int = 0


def match_ids(main: pl.DataFrame, values: pl.Series, tidy: bool) -> Match:
    """`main` has RECORD and VALUE for every row of the main table."""
    pairs = main.drop_nulls().unique()
    owners = pairs.group_by(VALUE).agg(pl.col(RECORD).min(), owners=pl.len())
    exact = owners.with_columns(pl.when(pl.col("owners") == 1).then(RECORD).alias(RECORD))
    found = values.drop_nulls().unique().to_frame(VALUE).join(exact, on=VALUE, how="left")
    clashing, loose = _tidied(dict(exact.select(VALUE, RECORD).iter_rows())) if tidy else (0, {})
    # An ID that is there as written is never looked for in any other way, even when it belongs to two
    left = found.filter(pl.col("owners").is_null())[VALUE].to_list() if tidy else []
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
        exact[RECORD].drop_nulls().unique(),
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
    to = {link.name.strip(): link.record for link in links}
    schema = {VALUE: pl.String(), RECORD: pl.String()}
    linked = pl.DataFrame({VALUE: list(to), RECORD: list(to.values())}, schema=schema).join(
        records.unique().to_frame(RECORD), on=RECORD, how="semi"
    )
    found = values.drop_nulls().unique().to_frame(VALUE).join(linked, on=VALUE, how="left")
    return Match(found.with_columns(tidied=pl.lit(False)), linked[RECORD].unique())
