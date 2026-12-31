"""Which rows belong to a record that is erased, or was. One place decides it, for finding and for leaving out."""

import base64
import hashlib
import hmac
from collections.abc import Callable, Iterable, Mapping

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
from churngrid_contract.models import Blocked

from .tidying import is_id, tidy_id

type Fits = Callable[[str], bool]


def as_text(column: pa.ChunkedArray) -> pa.Array:
    """As it is written. A whole number loses the .0 that comes from how it is kept."""
    if pa.types.is_floating(column.type):
        plain = [None if v is None else f"{v:.0f}" if v == int(v) else repr(v) for v in column.to_pylist()]
        return pa.array(plain, pa.string())
    return pa.concat_arrays(column.chunks).cast(pa.string()) if column.num_chunks else pa.array([], pa.string())


def _which(column: pa.ChunkedArray, fits: Fits) -> np.ndarray:
    """Each different value is looked at once."""
    coded = pc.dictionary_encode(as_text(column))
    yes = np.array([bool(v) and fits(v) for v in coded.dictionary.to_pylist()] + [False], bool)
    return yes[pc.fill_null(coded.indices, len(yes) - 1).to_numpy(zero_copy_only=False)]


def rows_that_fit(table: pa.Table, columns: Mapping[str, Fits]) -> np.ndarray:
    """A yes or no for each row: whether any of these columns fits."""
    found = np.zeros(table.num_rows, bool)
    for name, fits in columns.items():
        if name in table.schema.names:
            found |= _which(table[name], fits)
    return found


def means(exact: frozenset[str], tidy: frozenset[str], as_kept: Fits | None = None) -> Fits:
    """An ID as it is written, or once it is tidied. `as_kept` turns a value into what the lists hold."""
    same = as_kept or str
    return lambda value: same(value) in exact or (bool(tidy) and is_id(value) and same(tidy_id(value)) in tidy)


class Block:
    """Leaves out the rows of records that were erased. It only knows keyed hashes, and so nobody's ID."""

    def __init__(self, given: Blocked) -> None:
        plain = given.model_dump()
        key = base64.b64decode(plain["key"])

        def hashed(value: str) -> str:
            """`packages/sources` works out the same."""
            return hmac.digest(key, value.encode(), hashlib.sha256).hex()

        def unless(allowed: list[str], tidy: list[str], exact: Iterable[str] = ()) -> Fits:
            """An erased ID never comes back, and one that is only like it does if somebody has said that it may."""
            erased, alike = means(frozenset(exact), frozenset(), hashed), means(frozenset(), frozenset(tidy), hashed)
            other = frozenset(allowed)
            return lambda value: erased(value) or (alike(value) and hashed(value) not in other)

        columns = plain["columns"]
        self._erased = {c["column"]: unless(c["allowed"], c["tidy"], c["exact"]) for c in columns}
        self._near = {c["column"]: unless(c["allowed"], c["near"]) for c in columns if c["near"]}

    def rows(self, table: pa.Table) -> tuple[np.ndarray, int]:
        """A yes or no for each row, and how many of them are only like an erased one."""
        erased = rows_that_fit(table, self._erased)
        near = rows_that_fit(table, self._near) & ~erased
        return erased | near, int(near.sum())
