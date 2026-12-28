"""Works out what each column holds, from rows spread across the whole table (FR-41 to FR-43)."""

import re
from typing import Any

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc

from .table import number_text
from .values import dates, day_or_month, numbers, trim, yes_no

LOOK_AT = 200_000
SAMPLE_BYTES = 256 * 1024 * 1024
COUNTED = 50_000
FITS = 0.95
FIRST = 10
# A category has no more than this, unless its values repeat a great deal
MANY = 40

DATE_NAME = re.compile(r"date|_on$|_at$|start|renew|since|until|opened|issued|paid_on|due", re.IGNORECASE)
ID_NAME = re.compile(r"(^|_|\b)(id|ref|code|no|number|key|crn)$", re.IGNORECASE)
# These say so clearly enough for a number that repeats, such as the client of an invoice
SURE_NAME = re.compile(r"(^|_|\b)(id|ref)$|[a-z]I[dD]$", re.IGNORECASE)
# Things that are numbered one by one, when the column is called after the thing itself
NUMBERED = re.compile(r"^(account|booking|case|contract|invoice|job|order|policy|ticket)$", re.IGNORECASE)
# HB-1042, INV-20401, ACME07
CODE = r"^[A-Za-z][A-Za-z0-9/_.\-]*\d[A-Za-z0-9/_.\-]*$"
# Written where there is nothing to say
NO_ANSWER = ("?", "-", "n/a", "na", "n/k", "none", "null", "unknown", "not known", "not sure", "tbc", "#n/a")
# One, or several in a row
EMAIL = r"^[^@\s]+@[^@\s;,]+\.[A-Za-z]{2,}([;,]\s?[^@\s]+@[^@\s;,]+\.[A-Za-z]{2,})*$"
PHONE = r"^(?:\+\d|00\d|0\d|\(0|\(\+)[\d\s().\-]{7,18}$"
POSTCODE = r"^[A-Za-z]{1,2}\d[A-Za-z\d]? ?\d[A-Za-z]{2}$"
INSURANCE = r"^[A-CEGHJ-PR-TW-Za-ceghj-pr-tw-z]{2} ?\d{2} ?\d{2} ?\d{2} ?[A-Da-d]$"
CARD = r"^[3-6]\d{3}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7}$|^3[47]\d{2}[ -]?\d{6}[ -]?\d{5}$"
NAMES = (
    (
        "person",
        re.compile(
            r"(^|_|\b)(first|last|middle|full|sur|fore|given|family|contact)[ _]?name(_or_email)?$", re.IGNORECASE
        ),
    ),
    ("birth", re.compile(r"(^|_|\b)(dob|birth(day|_?date)?|date[ _]of[ _]birth)$", re.IGNORECASE)),
    ("phone", re.compile(r"(^|_|\b)(tel|telephone|(mobile[ _]?)?phone|mobile|fax)([ _]?(no|number))?$", re.IGNORECASE)),
    (
        "address",
        re.compile(r"(^|_|\b)(address([ _]?(line)?[ _]?\d)?|street|post[ _]?code|zip([ _]?code)?)$", re.IGNORECASE),
    ),
)


def _share(matches: pa.Array) -> float:
    return pc.mean(pc.fill_null(matches, False).cast(pa.int8())).as_py() or 0.0


def _like(column: pa.Array, pattern: str) -> float:
    return _share(pc.match_substring_regex(column, pattern))


def _card(value: str) -> bool:
    """Whether the last digit is the one a card number would have."""
    digits = [int(c) for c in value if c.isdigit()]
    doubled = (d if i % 2 == 0 else d * 2 - 9 * (d > 4) for i, d in enumerate(reversed(digits)))
    return 13 <= len(digits) <= 19 and sum(doubled) % 10 == 0


def flag(name: str, column: pa.Array) -> str | None:
    """Contact details and numbers that open something. By what they look like first, and then by name."""
    named = next((kind for kind, pattern in NAMES if pattern.search(name)), None)
    if not len(column):
        # Nothing to go by but the name. What arrives in it later would be the same kind of thing
        return named
    if _like(column, EMAIL) >= 0.3:
        return "email"
    if _like(column, INSURANCE) >= 0.2:
        return "national_insurance"
    if _like(column, CARD) >= 0.2:
        some = pc.filter(column, pc.match_substring_regex(column, CARD))[:2000].to_pylist()
        # One number in ten passes by accident
        if sum(map(_card, some)) > 0.5 * len(some):
            return "card"
    if _like(column, PHONE) >= 0.6:
        return "phone"
    if _like(column, POSTCODE) >= 0.6:
        return "address"
    return named


def hidden(value: str) -> str:
    return "•••• " + value[-4:] if len(value) > 4 else "••••"


class _Column:
    def __init__(self) -> None:
        self.filled = 0
        self.values: set[str] = set()
        self.more = False
        self.slashed = [0, 0, 0]

    def add(self, column: pa.Array) -> None:
        self.filled += len(column) - column.null_count
        if not self.more:
            self.values.update(pc.unique(trim(column.drop_null())).to_pylist())
            if len(self.values) > COUNTED:
                self.values = set()
                self.more = True
        some = column.drop_null()[:50]
        if len(some) and day_or_month(some)[0]:
            # Every value is looked at, because a single one can settle which way round they are
            self.slashed = [a + b for a, b in zip(self.slashed, day_or_month(column), strict=True)]


class Profile:
    """Give it every batch of one table, then ask what it holds."""

    def __init__(self) -> None:
        self.rows = 0
        self._columns: dict[str, _Column] = {}
        self._kept: list[pa.Table] = []
        self._kept_rows = 0
        self._every = 1
        self._first: list[dict[str, str | None]] = []

    def add(self, batch: pa.RecordBatch) -> None:
        for name, column in zip(batch.schema.names, batch.columns, strict=True):
            self._columns.setdefault(name, _Column()).add(column)
        if self.rows < FIRST:
            self._first += batch.slice(0, FIRST - self.rows).to_pylist()
        at = np.arange(-self.rows % self._every, batch.num_rows, self._every)
        self.rows += batch.num_rows
        if len(at) or not self._kept:
            self._kept.append(pa.Table.from_batches([batch if self._every == 1 else batch.take(pa.array(at))]))
            self._kept_rows += len(at)
        while self._kept_rows > LOOK_AT or (self._kept_rows > 1 and sum(t.nbytes for t in self._kept) > SAMPLE_BYTES):
            # Every other one goes, so what is left is still spread evenly from the first row to the last
            whole = pa.concat_tables(self._kept, promote_options="default")
            self._kept = [whole.take(pa.array(np.arange(0, whole.num_rows, 2)))]
            self._kept_rows = self._kept[0].num_rows
            self._every *= 2

    def result(self) -> dict[str, Any]:
        sample = pa.concat_tables(self._kept, promote_options="default")
        columns = []
        for name in self._columns:
            columns.append(self._one(name, sample[name].combine_chunks()))
        secret = {c["name"] for c in columns if c["flag"] in ("card", "national_insurance")}
        first = [
            [(hidden(v) if name in secret else v[:200]) if (v := row.get(name)) else None for name in self._columns]
            for row in self._first
        ]
        return {"rows": self.rows, "looked_at": sample.num_rows, "columns": columns, "first_rows": first}

    def _one(self, name: str, sample: pa.Array | pa.ChunkedArray) -> dict[str, Any]:
        seen = self._columns[name]
        if isinstance(sample, pa.ChunkedArray):
            sample = pa.concat_arrays(sample.chunks)
        values = trim(sample.drop_null())
        different = pc.unique(values)
        found = flag(name, values)
        kind, writing, assumed, fitted = self._type(name, values, len(different), seen)
        fits = fitted.is_valid() if fitted is not None else None
        misfits = [] if fits is None else pc.unique(pc.filter(values, pc.invert(fits))).to_pylist()
        low = high = None
        if kind in ("number", "date") and fitted is not None and pc.any(fits).as_py():
            ends = pc.min_max(fitted).as_py()
            low, high = (number_text(v) if kind == "number" else v.isoformat() for v in (ends["min"], ends["max"]))

        def shown(some: list[str]) -> list[str]:
            return [hidden(v) if found in ("card", "national_insurance") else v[:80] for v in some[:3]]

        return {
            "name": name,
            "type": kind,
            "writing": writing,
            "assumed": assumed,
            "blank": self.rows - seen.filled,
            "distinct": COUNTED if seen.more else len(seen.values),
            "more": seen.more,
            "unique": len(values) == len(sample) == len(different) > 0,
            "misfits": 0 if fits is None else len(values) - (pc.sum(fits).as_py() or 0),
            "misfit_examples": shown(misfits),
            "examples": shown(different[:3].to_pylist()),
            "low": low,
            "high": high,
            "flag": found,
        }

    def _is_id(self, name: str, values: pa.Array, different: int, number: bool) -> bool:
        """Something to join by, and never to add up or average."""
        if _like(values, r"[.,]\d") >= 0.05:
            return False
        many = different > MANY
        if (ID_NAME.search(name) and different > 0.9 * len(values)) or (many and SURE_NAME.search(name)):
            return True
        if number:
            return bool(NUMBERED.search(name)) and different == len(values) > FIRST
        return many and _like(values, CODE) >= FITS

    def _type(
        self, name: str, values: pa.Array, different: int, seen: _Column
    ) -> tuple[str, dict[str, bool], bool, pa.Array | None]:
        count = len(values)
        if not count:
            return "empty", {}, False, None
        if different <= 4:
            answers = yes_no(values)
            others = pc.utf8_lower(pc.filter(values, answers.is_null()))
            # A third answer matters, however rare: a 2 beside 0 and 1, or "notice" beside "active" and "left"
            if (
                _share(answers.is_valid()) >= FITS
                and pc.all(pc.is_in(others, pa.array(NO_ANSWER)), min_count=0).as_py()
            ):
                return "yes_no", {}, False, answers
        slashed, day, month = seen.slashed
        day_first = day >= month
        days = dates(values, day_first)
        if _share(days.is_valid()) >= FITS:
            return "date", {"day_first": day_first} if slashed else {}, bool(slashed and not day and not month), days
        point, comma = numbers(values), numbers(values, comma_decimal=True)
        # 1,234 alone could be either. Only a value that cannot be written the other way decides
        swap = _share(comma.is_valid()) > _share(point.is_valid())
        amounts = comma if swap else point
        fits = _share(amounts.is_valid())
        if fits >= FITS and DATE_NAME.search(name):
            days = dates(values, serial=True)
            if _share(days.is_valid()) >= FITS:
                return "date", {"serial": True}, False, days
        lengths = pc.utf8_length(values)
        if pc.max(lengths).as_py() < 40 and self._is_id(name, values, different, fits >= FITS):
            return "id", {}, False, None
        if fits >= FITS:
            return "number", {"comma_decimal": True} if swap else {}, False, amounts
        if _share(pc.greater(lengths, 28)) > 0.5 and different > 12:
            return "long_text", {}, False, None
        # A name on every row of a short table is not a category
        if (different <= MANY and not (different == count > 10)) or different < 0.1 * count:
            return "category", {}, False, None
        return "text", {}, False, None
