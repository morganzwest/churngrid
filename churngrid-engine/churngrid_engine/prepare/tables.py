"""Tables as they are on some days, read a few columns at a time.

A copy is typed already, by the reader. What a column is needed as can still differ from what it was kept as:
a number that is an ID, or a column that held text in an older copy. So each column is asked for as one of a
few kinds."""

import base64
from collections.abc import Callable, Iterable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date
from typing import Literal, Protocol

import polars as pl
import pyarrow.parquet as pq
from churngrid_contract.models import FilePass, TableCopies
from churngrid_service.errors import CannotDoError
from churngrid_service.files import fetch_sealed
from churngrid_service.sealed import Sealed

LARGEST_PART = 2 * 1024**3
AT_ONCE = 8

# `text` is a category, an ID or a name. `yes` is 1 or 0. Unknown is always null
Kind = Literal["number", "day", "yes", "text"]
Want = tuple[Kind, str]
_SENT_AS: dict[str, pl.DataType] = {"number": pl.Float64(), "yes_no": pl.Boolean()}
# The reader keeps no others, and the places in `windows` have no room for more
FIRST_DAY, LAST_DAY = date(1900, 1, 1), date(2199, 12, 31)
_MADE: dict[Kind, pl.DataType] = {
    "number": pl.Float64(),
    "day": pl.Date(),
    "yes": pl.Float64(),
    "text": pl.String(),
}


def called(kind: Kind, column: str) -> str:
    """What a column is called in a frame, so that one column can be there as two kinds."""
    return f"{kind}:{column}"


def as_kind(column: str, held: pl.DataType, kind: Kind) -> pl.Expr:
    """What does not fit is unknown, and is never guessed."""
    given = pl.col(column)
    if kind == "text":
        if held.is_float():
            whole = given.is_finite() & (given == given.floor()) & (given.abs() < 2**53)
            written = pl.when(whole).then(given.cast(pl.Int64, strict=False).cast(pl.String))
            made = written.otherwise(given.cast(pl.String))
        else:
            made = given.cast(pl.String).str.strip_chars()
        return pl.when(made != "").then(made)
    if kind == "day":
        if held == pl.String:
            given = given.str.head(10).str.to_date("%Y-%m-%d", strict=False)
        elif not held.is_temporal():
            return pl.lit(None, pl.Date)
        return pl.when(given.cast(pl.Date).is_between(FIRST_DAY, LAST_DAY)).then(given.cast(pl.Date))
    if held.is_temporal() or (kind == "yes" and held == pl.String):
        return pl.lit(None, pl.Float64)
    number = given.cast(pl.Float64, strict=False)
    return pl.when(number.is_in([0.0, 1.0]) if kind == "yes" else number.is_finite()).then(number)


type Make = Callable[[pl.DataFrame, bool], pl.DataFrame]


class Copies(Protocol):
    """The rows of one table on several days."""

    def read(self, columns: Sequence[str] | None, make: Make, newest: bool) -> list[pl.DataFrame]:
        """One frame for each copy, oldest first, or only the last. `make` is done to each piece as it
        arrives, and is told whether that piece is in the newest copy."""


@dataclass(frozen=True)
class Held:
    """Copies that are in memory already."""

    frames: Sequence[pl.DataFrame]

    def read(self, columns: Sequence[str] | None, make: Make, newest: bool) -> list[pl.DataFrame]:
        return [make(f, f is self.frames[-1]) for f in (self.frames[-1:] if newest else self.frames)]


@dataclass(frozen=True)
class Stored:
    """Copies in object storage. A part that several of them share is read once."""

    copies: Sequence[Sequence[FilePass]]

    def read(self, columns: Sequence[str] | None, make: Make, newest: bool) -> list[pl.DataFrame]:
        copies = self.copies[-1:] if newest else self.copies
        wanted = {_place(part): part for parts in copies for part in parts}
        last = {_place(part) for part in copies[-1]}
        with ThreadPoolExecutor(AT_ONCE) as pool:
            made = pool.map(lambda place: make(_part(wanted[place], columns), place in last), wanted)
            found = dict(zip(wanted, made, strict=True))
        return [pl.concat([found[_place(part)] for part in parts], how="vertical") for parts in copies]


def _place(given: FilePass) -> tuple[str | None, str | None, str]:
    """The address without its signature, which may differ each time a pass is made."""
    return given.url.host, given.url.path, given.key


def _part(given: FilePass, columns: Sequence[str] | None) -> pl.DataFrame:
    with fetch_sealed(given, LARGEST_PART) as file:
        parquet = pq.ParquetFile(Sealed(file, base64.b64decode(given.key), given.size or 0))
        there = parquet.schema_arrow.names
        some = there if columns is None else [name for name in columns if name in there]
        # Several parts are read at once already
        rows = parquet.read(columns=some, use_threads=False)
    frame = pl.from_arrow(rows) if rows.num_columns else pl.DataFrame(height=rows.num_rows)
    assert isinstance(frame, pl.DataFrame)  # noqa: S101
    return frame


@dataclass(frozen=True)
class Table:
    id: str
    # For labels and for people
    name: str
    types: Mapping[str, str]
    # The day each copy was made, oldest first
    taken: Sequence[date]
    copies: Copies = field(repr=False)

    def frames(self, wants: Iterable[Want], newest: bool = False) -> list[pl.DataFrame]:
        """Each copy with only what is wanted, in the order the rows are kept."""
        wants = list(dict.fromkeys(wants))
        for _, column in wants:
            if column not in self.types:
                raise CannotDoError(
                    f"{self.name} has no column “{column}” any more. Change the data map or the recipe."
                )

        def make(piece: pl.DataFrame, last: bool) -> pl.DataFrame:
            held, place = _by_place(piece)
            # A column that came later is unknown in the copies before it. The newest copy has them all, or it
            # is not a copy of this table
            if last and not all(column in place for _, column in wants):
                raise CannotDoError(
                    f"The newest copy of {self.name} is not what it should be. Copy it again."
                )
            return held.select(
                (as_kind(place[c], held.schema[place[c]], kind) if c in place else pl.lit(None))
                .cast(_MADE[kind])
                .alias(called(kind, c))
                for kind, c in wants
            )

        # Always at least one column that is there, because a frame without any has no rows either
        return self.copies.read(list(dict.fromkeys(c for _, c in wants)), make, newest)

    def newest(self, wants: Iterable[Want]) -> pl.DataFrame:
        return self.frames(wants, newest=True)[-1]

    def blanks(self) -> list[pl.Series]:
        """How many values each row lacks, for "the most complete one". The rows are in the same order as in
        `frames`."""

        def make(piece: pl.DataFrame, _: bool) -> pl.DataFrame:
            held, place = _by_place(piece)
            # Only those that are there, because an older copy may lack a column altogether
            here = [
                (pl.col(at) == "").fill_null(True) if held.schema[at] == pl.String else pl.col(at).is_null()
                for c, at in place.items()
                if c in self.types
            ]
            return held.select((pl.sum_horizontal(here) if here else pl.lit(0)).alias("blanks"))

        return [frame["blanks"] for frame in self.copies.read(None, make, newest=False)]


def _by_place(piece: pl.DataFrame) -> tuple[pl.DataFrame, dict[str, str]]:
    """Under names of our own. Polars would read a column called `*` or `^fee$` as a pattern."""
    place = {column: f"c{i}" for i, column in enumerate(piece.columns)}
    return piece.rename(place), place


def held(
    table: str, name: str, types: Mapping[str, str], frames: Sequence[tuple[date, pl.DataFrame]]
) -> Table:
    return Table(table, name, types, [taken for taken, _ in frames], Held([frame for _, frame in frames]))


def stored(given: TableCopies) -> Table:
    return Table(
        given.table,
        given.name,
        {column.name: column.type for column in given.columns},
        [copy.taken for copy in given.copies],
        Stored([copy.parts for copy in given.copies]),
    )


def frame_of(rows: Sequence[Mapping[str, object]], types: Mapping[str, str]) -> pl.DataFrame:
    """Rows that were sent. Days are text here, and become days when they are asked for."""
    schema = {c: _SENT_AS.get(kind, pl.String()) for c, kind in types.items()}
    return pl.DataFrame(
        [[row.get(c) for c in schema] for row in rows], schema=schema, orient="row", strict=False
    )
