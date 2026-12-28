"""What the newest copies hold, for the words beside each step and for showing what a step does (FR-55)."""

from collections.abc import Mapping
from dataclasses import dataclass
from functools import cached_property
from typing import Any

import polars as pl
from churngrid_contract.models import Join

from churngrid_engine.facts import RECORD

from .matching import VALUE, Match
from .records import Asked, refuse_long
from .tables import Kind, Want, called

ROWS = "rows"
SHOWN = 40


@dataclass(frozen=True)
class Found:
    """What came of matching one table."""

    match: Match
    # VALUE, RECORD, `tidied` and ROWS, for each different value of its column
    values: pl.DataFrame
    rows: int

    @cached_property
    def matched(self) -> int:
        return int(self.values.filter(pl.col(RECORD).is_not_null())[ROWS].sum())

    @cached_property
    def tidied(self) -> int:
        return int(self.values.filter("tidied")[ROWS].sum())

    @property
    def approved(self) -> int:
        return self.values[RECORD].count()

    @property
    def examples(self) -> list[dict[str, Any]]:
        some = self.values.sort([pl.col(RECORD).is_not_null(), -pl.col(ROWS).cast(pl.Int64), VALUE]).head(
            SHOWN
        )
        return some.select(pl.col(VALUE).str.head(200), RECORD, ROWS).to_dicts()


class Seen:
    def __init__(self, asked: Asked) -> None:
        self.asked = asked
        self._frames: dict[str, pl.DataFrame] = {}

    def _frame(self, table: str) -> pl.DataFrame:
        """The newest copy, without the texts that nothing here looks at."""
        if table not in self._frames:
            map_, types = self.asked.map, self.asked.table(table).types
            wants: list[Want] = []
            join = next((j for j in map_.joins if j.table == table), None)
            skip = {"long_text"} if join is None or not join.date else {"long_text", "text", "category", "id"}
            for column, kind in types.items():
                if kind not in skip:
                    made: Kind = "day" if kind == "date" else self.asked.kind(table, column)
                    wants.append((made, column))
            wants.append(("text", map_.id if join is None else join.column))
            self._frames[table] = self.asked.table(table).newest(wants)
        return self._frames[table]

    def _column(self, table: str, column: str) -> pl.Series:
        kept = self.asked.table(table).types[column]
        made: Kind = "day" if kept == "date" else self.asked.kind(table, column)
        return self._frame(table)[called(made, column)]

    def different(self, table: str, column: str) -> int:
        return self._column(table, column).drop_nulls().n_unique()

    def height(self, table: str) -> int:
        return self._frame(table).height

    def columns(self, kind: str | None = None, used: bool = False) -> list[dict[str, Any]]:
        """Columns of one type in every table of the map, or the ones of the main table that are facts."""
        map_ = self.asked.map
        use = {c.name for c in map_.columns if c.use == "use"}
        out = []
        for table in dict.fromkeys([map_.main, *(j.table for j in map_.joins if j.on and not used)]):
            for name, kept in self.asked.table(table).types.items():
                if (kept == "long_text") or (used and name not in use) or (kind and kept != kind):
                    continue
                values = self._column(table, name)
                out.append(
                    {
                        "table": table,
                        "name": name,
                        "type": kept,
                        "rows": len(values),
                        "blank": values.null_count(),
                    }
                )
        return out

    def counts(self, column: str) -> dict[str, int]:
        """The different values of a column of the main table, and how many rows have each."""
        values = self._frame(self.asked.map.main)
        name = called("text", column)
        return dict(values[name].drop_nulls().value_counts().iter_rows()) if name in values.columns else {}

    @cached_property
    def repeats(self) -> pl.DataFrame:
        ids = self._frame(self.asked.map.main)[called("text", self.asked.map.id)].drop_nulls()
        refuse_long(self.asked, ids)
        counted = ids.alias(RECORD).value_counts(name=ROWS).filter(pl.col(ROWS) > 1)
        return counted.sort([ROWS, RECORD], descending=[True, False])

    @cached_property
    def _ids(self) -> list[pl.DataFrame]:
        """The IDs of each copy of the main table."""
        map_ = self.asked.map
        copies = self.asked.main.frames(
            [("text", map_.id), *(("text", j.main) for j in map_.joins if j.on and j.by == "id")]
        )
        for copy in copies:
            refuse_long(self.asked, copy[called("text", map_.id)])
        return copies

    @cached_property
    def matches(self) -> Mapping[str, tuple[Join, Found]]:
        """Every table that the map joins, whether or not the recipe uses it."""
        return self._matched(self.asked.has("tidy_ids"))

    @cached_property
    def tidied(self) -> Mapping[str, tuple[Join, Found]]:
        """The same with tidied IDs, whether or not the recipe tidies them."""
        return self.matches if self.asked.has("tidy_ids") else self._matched(True)

    def _matched(self, tidy: bool) -> Mapping[str, tuple[Join, Found]]:
        out = {}
        for join in self.asked.map.joins:
            if not join.on:
                continue
            values = self._frame(join.table)[called("text", join.column)]
            match = self.asked.match(join, self._ids, values, tidy)
            counted = values.drop_nulls().alias(VALUE).value_counts(name=ROWS)
            out[join.table] = join, Found(match, match.values.join(counted, on=VALUE), len(values))
        return out

    def tidied_ids(self) -> list[dict[str, Any]]:
        """IDs that find their record only once tidied: as they arrived, and as the main table writes them."""
        out = []
        for join, found in self.tidied.values():
            if join.by != "id":
                continue
            own = self._ids[-1].select(
                pl.col(called("text", self.asked.map.id)).alias(RECORD),
                pl.col(called("text", join.main)).str.head(200).alias("becomes"),
            )
            out.append(
                found.values.filter("tidied")
                .join(own.drop_nulls().unique(RECORD, keep="first", maintain_order=True), on=RECORD)
                .select(pl.col(VALUE).str.head(200).alias("was"), "becomes", ROWS)
            )
        if not out:
            return []
        return pl.concat(out).sort([ROWS, "was"], descending=[True, False]).head(1000).to_dicts()
