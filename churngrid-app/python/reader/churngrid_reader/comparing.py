"""Finds which new column a missing one became, by laying rows of the last copy beside the same rows now (FR-47)."""

import io
from collections.abc import Sequence
from typing import Any

import pyarrow as pa
import pyarrow.compute as pc
from churngrid_contract.models import ColumnPlan, FilePass

from .copying import Copy, one, read_part, source_name
from .profile import Profile

ROWS = 20_000
# Half the rows agreeing says little when two columns only ever hold yes and no. This much must be left once
# the agreement that chance alone would give is taken away
BEYOND_CHANCE = 0.5


class Comparing:
    def __init__(self, columns: Sequence[ColumnPlan], key: str | None, last: Sequence[FilePass]) -> None:
        self._plans = [column for column in columns if column.keep]
        self._known = {source_name(column) for column in columns}
        self._key = key
        # Only for giving rows their types. Nothing is kept in it
        self._copy = Copy(columns, key, io.BytesIO())
        self._profile = Profile()
        self._old = self._some(last)
        self._by: list[str] | None = None
        self._wanted: pa.Array | None = None
        self._found: list[pa.Table] = []

    @staticmethod
    def _some(last: Sequence[FilePass]) -> pa.Table | None:
        held: list[pa.Table] = []
        for given in last:
            held.append(read_part(given))
            if sum(table.num_rows for table in held) >= ROWS:
                break
        if not held:
            return None
        return pa.concat_tables(held, promote_options="default").slice(0, ROWS).combine_chunks()

    def add(self, batch: pa.RecordBatch) -> None:
        self._profile.add(batch)
        table = self._copy.typed(batch)
        if self._old is None or not self._old.num_rows:
            return
        if self._by is None:
            here = set(batch.schema.names)
            self._by = self._told_by(self._old, [p for p in self._plans if source_name(p) in here])
            if self._by:
                self._wanted = _joined(self._old, self._by)
        if self._wanted is None:
            return
        ids = _joined(table, self._by)
        same = pc.is_in(ids, value_set=self._wanted)
        if pc.any(same).as_py():
            new = batch.select([name for name in batch.schema.names if name not in self._known])
            held = pa.Table.from_batches([new]) if new.num_columns else pa.table({"\0rows": pa.nulls(len(ids))})
            self._found.append(held.append_column("\0id", ids).filter(same))

    def _told_by(self, old: pa.Table, plans: Sequence[ColumnPlan]) -> list[str]:
        """What tells one row from another: one column whose values never repeat, or else everything together."""
        here = [p for p in plans if p.name in old.schema.names]
        first = {"id": 1, "text": 2, "long_text": 3, "category": 4}
        for plan in sorted(here, key=lambda p: 0 if p.name == self._key else first.get(p.type, 9)):
            column = one(old[plan.name])
            if not column.null_count and len(pc.unique(column)) == len(column):
                return [plan.name]
        return [p.name for p in here]

    def result(self) -> dict[str, Any]:
        found = self._profile.result()["columns"]
        now = {column["name"]: column for column in found}
        rows, misfits = self._profile.rows, self._copy.counts.misfits
        compared, matches = self._matches([p for p in self._plans if source_name(p) not in now])
        return {
            "rows": rows,
            "compared": compared,
            "fits": [
                {
                    "column": plan.name,
                    "filled": rows - now[source_name(plan)]["blank"],
                    "misfits": misfits.get(plan.name, 0),
                }
                for plan in self._plans
                if source_name(plan) in now
            ],
            "columns": found,
            "matches": matches,
        }

    def _matches(self, missing: Sequence[ColumnPlan]) -> tuple[int, list[dict[str, Any]]]:
        if self._old is None or self._wanted is None or not self._found:
            return 0, []
        new = pa.concat_tables(self._found, promote_options="default").combine_chunks()
        # Rows that cannot be told apart, in either of the two, say nothing
        ids = _once(one(new["\0id"]))
        ids = ids.filter(pc.is_in(ids, value_set=_once(self._wanted)))
        old = self._old.take(pc.index_in(ids, value_set=self._wanted))
        new = new.take(pc.index_in(ids, value_set=one(new["\0id"])))
        possible = []
        for plan in missing:
            if plan.name not in old.schema.names:
                continue
            for name in new.schema.names:
                if name.startswith("\0"):
                    continue
                batch = pa.record_batch([one(new[name])], names=[source_name(plan)])
                share = alike(one(old[plan.name]), one(self._copy.typed(batch)[plan.name]))
                if share is not None:
                    possible.append((share, plan.name, name))
        out: list[dict[str, Any]] = []
        for share, gone, name in sorted(possible, key=lambda p: -p[0]):
            if all(gone != m["missing"] and name != m["added"] for m in out):
                # Never a hundred for something that is not quite all
                out.append({"missing": gone, "added": name, "share": int(100 * share)})
        return len(ids), out


def alike(old: pa.Array, new: pa.Array) -> float | None:
    """In how many rows two columns hold the same. None when that says nothing."""
    either = pc.or_(old.is_valid(), new.is_valid())
    old, new = old.filter(either), new.filter(either)
    if not len(old):
        return None
    share = (pc.sum(pc.fill_null(pc.equal(old, new), False)).as_py() or 0) / len(old)
    before, now = ({v["values"]: v["counts"] for v in pc.value_counts(c).to_pylist()} for c in (old, new))
    chance = sum(count * now.get(value, 0) for value, count in before.items() if value is not None) / len(old) ** 2
    # The same word on every row, before and now
    if chance > 0.98:
        return share if share > 0.98 else None
    return share if share >= 0.5 and (share - chance) / (1 - chance) >= BEYOND_CHANCE else None


def _joined(table: pa.Table, names: Sequence[str]) -> pa.Array:
    text = [pc.fill_null(one(table[name]).cast(pa.string()), "\0") for name in names]
    return text[0] if len(text) == 1 else pc.binary_join_element_wise(*text, "\x1f")


def _once(ids: pa.Array) -> pa.Array:
    counts = pc.value_counts(ids)
    return counts.field("values").filter(pc.equal(counts.field("counts"), 1))
