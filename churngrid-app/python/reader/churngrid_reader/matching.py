"""Finds which record the rows of other tables belong to, over whole copies (FR-52, FR-113 to FR-117).

An ID that points to two records is matched to neither. Names are only ever suggested: a person decides (T-22).
"""

import itertools
import json
import math
from collections import Counter
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from typing import Any

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
from churngrid_contract.models import FilePass, MatchMain, MatchRequest, MatchTable
from churngrid_service.files import send

from .copying import one, read_part
from .tidying import tidy_id, tidy_name

# Which column fits best is found on some rows, and then every row is counted
SOME = 20_000
# Another ID has to do better than the record's own by this much
BETTER = 0.02
# One row for each record, give or take one in twenty
SINGLE = 1.05
# Longer than any name, or any ID
LONGEST_NAME = 300
LONGEST_ID = 200
# Out of a hundred
CLOSE, POSSIBLE, WORTH_SHOWING = 90, 78, 60
MOST_RECORDS = 5
# Pairs whose names are kept as yes and no. A byte for each record and pair, so there must not be too many
COMMON = 400
# So that what two names have in common fits into a byte
MOST_LETTERS = 250

type Counts = Mapping[str, int]


def match(asked: MatchRequest, report: Callable[[int], None]) -> dict[str, Any]:
    main = Main(asked.main)
    out = []
    for i, table in enumerate(asked.tables):
        done = 100 * (i + 1) // (len(asked.tables) + 1)
        report(done)
        out.append(_table(main, table))
    return {"main": main.result(), "tables": out}


def _table(main: "Main", asked: MatchTable) -> dict[str, Any]:
    plain = asked.model_dump(include={"ids", "names"})
    return {
        "table": asked.table,
        "id": main.best_id(asked.parts, plain["ids"]),
        "name": main.best_name(asked.parts, plain["names"], asked.guesses),
    }


def _columns(parts: Sequence[FilePass], names: Iterable[str]) -> Iterator[pa.Table]:
    wanted = list(dict.fromkeys(names))
    for given in parts:
        yield read_part(given, wanted)


def _text(column: pa.ChunkedArray) -> pa.Array:
    """As it is written. A whole number loses the .0 that comes from how it is kept."""
    if pa.types.is_floating(column.type):
        plain = [None if v is None else f"{v:.0f}" if v == int(v) else repr(v) for v in column.to_pylist()]
        return pa.array(plain, pa.string())
    return one(column).cast(pa.string())


def _count(parts: Sequence[FilePass], column: str) -> tuple[int, Counter[str]]:
    """How many rows there are, and how often each value is in them."""
    rows = 0
    counts: Counter[str] = Counter()
    for table in _columns(parts, [column]):
        rows += table.num_rows
        for found in pc.value_counts(_text(table[column])).to_pylist():
            if found["values"]:
                counts[found["values"]] += found["counts"]
    return rows, counts


class Linker:
    """The one place that decides which record an ID means. It never guesses between two."""

    def __init__(self, pairs: Iterable[tuple[str | None, str | None]]) -> None:
        self._exact: dict[str, str | None] = {}
        self._loose: dict[str, str | None] = {}
        for key, record in pairs:
            if not key or not record:
                continue
            if self._exact.setdefault(key, record) != record:
                self._exact[key] = None
        self.shared = sum(record is None for record in self._exact.values())
        same: dict[str, list[str]] = {}
        for key in self._exact:
            same.setdefault(tidy_id(key), []).append(key)
        self.clash = 0
        for tidied, keys in same.items():
            records = {self._exact[key] for key in keys}
            self._loose[tidied] = records.pop() if len(records) == 1 else None
            if records:
                self.clash += len(keys)

    def exact(self, key: str) -> bool:
        return key in self._exact

    def to(self, key: str) -> str | None:
        """Exactly as written comes first. An ID that is there and shared does not go on to look for another."""
        if key in self._exact:
            return self._exact[key]
        return self._loose.get(tidy_id(key))


class Main:
    def __init__(self, asked: MatchMain) -> None:
        plain = asked.model_dump(exclude={"parts"})
        self._id: str = plain["id"]
        self._name: str | None = plain["name"]
        self._keys: list[str] = plain["keys"]
        outcome: str | None = plain["outcome"]
        told = list(dict.fromkeys(name for name in (self._id, self._name, *self._keys) if name))
        self._values: dict[str, list[str | None]] = {name: [] for name in told}
        self._rows = happened = 0
        for table in _columns(asked.parts, [*told, *([outcome] if outcome else [])]):
            self._rows += table.num_rows
            for name in told:
                self._values[name] += _text(table[name]).to_pylist()
            if outcome and pa.types.is_boolean(table[outcome].type):
                happened += pc.sum(table[outcome]).as_py() or 0
        self._happened = happened if outcome else None
        self._linkers: dict[str, Linker] = {}
        self._names: Names | None = None

    def result(self) -> dict[str, Any]:
        records = len({v for v in self._values[self._id] if v})
        return {"rows": self._rows, "records": records, "happened": self._happened}

    def _linker(self, key: str) -> Linker:
        if key not in self._linkers:
            self._linkers[key] = Linker(zip(self._values[key], self._values[self._id], strict=True))
        return self._linkers[key]

    def names(self) -> "Names":
        if self._names is None:
            assert self._name is not None  # noqa: S101
            known: dict[str, str] = {}
            for record, name in zip(self._values[self._id], self._values[self._name], strict=True):
                if record and name and len(record) <= LONGEST_ID:
                    known.setdefault(record, name[:LONGEST_NAME])
            self._names = Names(known)
        return self._names

    def best_id(self, parts: Sequence[FilePass], columns: Sequence[str]) -> dict[str, Any] | None:
        """The pair of columns with which most rows find a record. The record's own ID wins when it is as good."""
        pairs = [(key, column) for key in self._keys for column in columns]
        if len(pairs) > 1:
            some = _some(parts, columns)
            best: tuple[float, str, str] | None = None
            for key, column in sorted(pairs, key=lambda p: p[0] != self._id):
                counts = some[column]
                if not counts:
                    continue
                linker = self._linker(key)
                share = sum(n for v, n in counts.items() if linker.to(v)) / counts.total()
                ahead = 0 if key == self._id else BETTER
                if best is None or share > best[0] + ahead:
                    best = (share, key, column)
            pairs = [best[1:]] if best else []
        if not pairs:
            return None
        [(key, column)] = pairs
        rows, counts = _count(parts, column)
        linker = self._linker(key)
        found = tidied = 0
        per: set[str] = set()
        for value, n in counts.items():
            if record := linker.to(value):
                found += n
                per.add(record)
                if not linker.exact(value):
                    tidied += n
        return {
            "column": column,
            "main": key,
            "rows": rows,
            "found": found,
            # A table where nothing was found says as much by its own IDs
            "single": found / len(per) < SINGLE if per else _single(counts),
            "tidied": tidied,
            "shared": linker.shared,
            "clash": linker.clash,
        }

    def best_name(
        self, parts: Sequence[FilePass], columns: Sequence[str], guesses: FilePass | None
    ) -> dict[str, Any] | None:
        if not columns or self._name is None:
            return None
        names = self.names()
        column = columns[0]
        if len(columns) > 1:
            some = _some(parts, columns)
            # Three different names at least, or a column of two words could look like a perfect one
            shares = {c: sum(names.same(v) > 0 for v in n) / len(n) for c, n in some.items() if len(n) >= 3}
            if not shares:
                return None
            column = max(shares, key=lambda c: shares[c])
        rows, counts = _count(parts, column)
        counts = Counter({name: n for name, n in counts.items() if len(name) <= LONGEST_NAME})
        if guesses:
            send(guesses, _pieces(names.guesses(counts)))
        return {
            "column": column,
            "main": self._name,
            "rows": rows,
            "found": sum(n for name, n in counts.items() if names.same(name) == 1),
            "single": _single(counts),
            "names": len(counts),
        }


def _single(counts: Counter[str]) -> bool:
    return counts.total() / max(1, len(counts)) < SINGLE


def _some(parts: Sequence[FilePass], columns: Sequence[str]) -> dict[str, Counter[str]]:
    """Rows from all over a table. They are in order of their record, so the first ones would say little."""
    found: dict[str, Counter[str]] = {column: Counter() for column in columns}
    rows = 0
    for table in _columns(parts, columns):
        step = max(1, table.num_rows // SOME)
        rows += table.num_rows // step
        chosen = table.take(pa.array(np.arange(0, table.num_rows, step)))
        for column in columns:
            found[column].update(v for v in _text(chosen[column]).to_pylist() if v)
        if rows >= SOME:
            break
    return found


def _pieces(guesses: Iterable[dict[str, Any]]) -> Iterator[bytes]:
    before = b"["
    for guess in guesses:
        yield before + json.dumps(guess, ensure_ascii=False).encode()
        before = b","
    yield b"[]" if before == b"[" else b"]"


class Names:
    """The names of the records, and which of them a name might be.

    Two names are as close as the share of letter pairs they have in common. For each pair it is known which names have
    it, so adding those up for a name says at once how many it has in common with every other.
    """

    def __init__(self, known: Mapping[str, str]) -> None:
        self._ids, self._names = list(known), list(known.values())
        self._tidy = [tidy_name(name) for name in self._names]
        self._by_name: dict[str, list[int]] = {}
        for i, tidied in enumerate(self._tidy):
            self._by_name.setdefault(tidied, []).append(i)
        # Records with the same name are compared once. In order of length, because only some lengths can be close
        pairs = sorted(((_pairs(name), name) for name in self._by_name if name), key=lambda p: len(p[0]))
        self._different = [name for _, name in pairs]
        self._lengths = np.array([len(p) for p, _ in pairs], np.int64)
        self._first = np.array([self._by_name[name][0] for name in self._different], np.int64)
        lists: dict[tuple[str, int], list[int]] = {}
        for i, (found, _) in enumerate(pairs):
            for pair in found:
                lists.setdefault(pair, []).append(i)
        # Which names have a pair: a byte for each name when many have it, and otherwise the list of those that do.
        # Bytes are added eight at a time as one large number, which is several times faster. None ever gets to 256
        order = sorted(lists, key=lambda p: -len(lists[p]))
        self._few = {pair: np.array(lists[pair], np.int64) for pair in order[COMMON:]}
        self._many: dict[tuple[str, int], np.ndarray] = {}
        for pair in order[:COMMON]:
            yes = np.zeros((len(pairs) + 7) // 8 * 8, np.uint8)
            yes[lists[pair]] = 1
            self._many[pair] = yes.view(np.uint64)

    def same(self, name: str) -> int:
        """How many records have this name, once capitals, punctuation and words such as Ltd are ignored."""
        tidied = tidy_name(name)
        return len(self._by_name.get(tidied, ())) if tidied else 0

    def guesses(self, counts: Counts) -> list[dict[str, Any]]:
        """Every name, in the order in which somebody should look at them."""
        first = {"several": 0, "possible": 1, "close": 2, "same": 3, "none": 4}
        found = [{"name": name, "rows": rows, **self._guess(name)} for name, rows in counts.items()]
        return sorted(found, key=lambda g: (first[g["close"]], -g["rows"], g["name"]))

    def _guess(self, given: str) -> dict[str, Any]:
        name = tidy_name(given)
        same = self._by_name.get(name, []) if name else []
        if len(same) > 1:
            return {"close": "several", "records": [self._record(i, 100) for i in same[:MOST_RECORDS]]}
        near = [(100, i) for i in same]
        for share, other in self._near(name):
            if other != name:
                # Never a hundred for something that is not quite the same
                near += [(min(99, share), i) for i in self._by_name[other]]
        records = [self._record(i, alike) for alike, i in near[:MOST_RECORDS]]
        top = near[0][0] if near else 0
        close = "same" if same else "close" if top >= CLOSE else "possible" if top >= POSSIBLE else "none"
        return {"close": close, "records": [] if close == "none" else records}

    def _record(self, i: int, alike: int) -> dict[str, Any]:
        return {"id": self._ids[i], "name": self._names[i], "alike": alike}

    def _near(self, name: str) -> list[tuple[int, str]]:
        """The closest names with how alike they are, best first."""
        pairs = _pairs(name)
        size = len(pairs)
        if not size:
            return []
        # Even a name with no other pairs needs this many of them, and may not be much shorter or longer
        least = math.ceil(size * WORTH_SHOWING / (200 - WORTH_SHOWING))
        most = size * (200 - WORTH_SHOWING) // WORTH_SHOWING
        low, high = (int(i) for i in np.searchsorted(self._lengths, [least, most + 1]))
        low, high = low // 8, (high + 7) // 8
        eights = np.zeros(high - low, np.uint64)
        both = eights.view(np.uint8)
        low, high = low * 8, high * 8
        for pair in pairs:
            if pair in self._many:
                eights += self._many[pair][low // 8 : high // 8]
            elif pair in self._few:
                rows = self._few[pair]
                start, end = np.searchsorted(rows, [low, high])
                both[rows[start:end] - low] += 1
        rows = np.flatnonzero(both >= least)
        # A pair that no record has can be in none of them, and still counts against the share
        alike = 200 * both[rows].astype(np.int64) // (size + self._lengths[rows + low])
        near = np.flatnonzero(alike >= WORTH_SHOWING)
        # Of two that are as close, the one that comes first in the table
        best = near[np.lexsort((self._first[rows[near] + low], -alike[near]))[: MOST_RECORDS + 1]]
        return [(int(alike[i]), self._different[rows[i] + low]) for i in best]


def _pairs(name: str) -> list[tuple[str, int]]:
    """Each two letters that stand together. The second time the same two turn up they count as another pair."""
    text = name.replace(" ", "")[:MOST_LETTERS]
    seen: dict[str, int] = {}
    out = []
    for pair in map("".join, itertools.pairwise(text)):
        seen[pair] = seen.get(pair, 0) + 1
        out.append((pair, seen[pair]))
    return out
