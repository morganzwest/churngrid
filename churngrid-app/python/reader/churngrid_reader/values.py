"""Turns text into numbers, dates, and yes or no. What does not fit becomes blank and is never guessed."""

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc

YES = ("yes", "y", "true", "t", "1", "left", "churned", "cancelled", "canceled", "lost", "late")
NO = ("no", "n", "false", "f", "0", "active", "stayed", "current", "live", "on time")
MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
FULL_MONTHS = (
    *("january", "february", "march", "april", "may", "june", "july"),
    *("august", "september", "sept", "october", "november", "december"),
)
GAPS = r" '\x{00A0}\x{202F}"
# No leading zeros, which only codes have, and no more digits than a number can hold exactly
WHOLE = r"(?:0|[1-9]\d{0,14})"
TIME = (
    r"(?:[T ,]+\d{1,2}[:.]\d{2}(?:[:.]\d{2}(?:[.,]\d+)?)? ?(?:[AaPp]\.?[Mm]\.?)?(?: ?(?:Z|UTC|GMT|[+-]\d{2}:?\d{2}))?)?"
)
ISO = rf"^(?P<y>\d{{4}})[-/.](?P<m>\d{{1,2}})[-/.](?P<d>\d{{1,2}}){TIME}$"
COMPACT = r"^(?P<y>(?:19|20)\d{2})(?P<m>\d{2})(?P<d>\d{2})$"
SLASHED = rf"^(?P<a>\d{{1,2}})[/.-](?P<b>\d{{1,2}})[/.-](?P<y>\d{{4}}|\d{{2}}){TIME}$"
_DAY = r"(?:[A-Za-z]{3,9},? )?"
NAMED = rf"^{_DAY}(?P<d>\d{{1,2}})(?:st|nd|rd|th)?[ -](?P<w>[A-Za-z]{{3,9}})\.?,?[ -](?P<y>\d{{4}}|\d{{2}}){TIME}$"
MONTH_NAMED = rf"^{_DAY}(?P<w>[A-Za-z]{{3,9}})\.? (?P<d>\d{{1,2}})(?:st|nd|rd|th)?,? (?P<y>\d{{4}}){TIME}$"
NEVER = np.datetime64("NaT", "D")
SERIAL = r"^[2-7]\d{4}(?:\.\d+)?$"


def trim(column: pa.Array) -> pa.Array:
    return pc.utf8_trim_whitespace(column)


def _keep(column: pa.Array, fits: pa.Array) -> pa.Array:
    return pc.if_else(pc.fill_null(fits, False), column, pa.scalar(None, column.type))


def numbers(column: pa.Array, comma_decimal: bool = False) -> pa.Array:
    """£1,234.50, 12%, (300) and 1 234 are numbers. 00123 and +44 20 are not."""
    text = trim(column)
    # Minus one hundred, as accounts write it
    text = pc.replace_substring_regex(text, r"^\((.*\d.*)\)$", r"-\1")
    text = pc.replace_substring_regex(text, r"^([-+]?)\s*[£$€]\s*", r"\1")
    text = pc.replace_substring_regex(text, r"(\d)\s*%$", r"\1")
    point, group = (",", r"\.") if comma_decimal else (r"\.", ",")
    shape = (
        rf"^-?[1-9]\d{{0,2}}(?:[{group}{GAPS}]\d{{3}}){{1,4}}(?:{point}\d+)?$"
        rf"|^[-+]?{WHOLE}(?:{point}\d+)?$|^[-+]?{point}\d+$"
    )
    text = _keep(text, pc.match_substring_regex(text, shape))
    text = pc.replace_substring_regex(text, rf"[{group}{GAPS}+]", "")
    if comma_decimal:
        text = pc.replace_substring(text, ",", ".")
    return pc.cast(text, pa.float64())


def yes_no(column: pa.Array) -> pa.Array:
    text = pc.utf8_lower(trim(column))
    yes = pc.is_in(text, pa.array(YES))
    return _keep(yes, pc.or_(yes, pc.is_in(text, pa.array(NO))))


def _parts(text: pa.Array, pattern: str) -> dict[str, np.ndarray]:
    """The pieces of each value that matches, and where they are."""
    found = pc.extract_regex(text, pattern)
    at = np.flatnonzero(found.is_valid().to_numpy(zero_copy_only=False))
    out = {"at": at}
    kept = found.take(pa.array(at))
    for name in found.type.names:
        piece = kept.field(name)
        if name == "w":
            word = pc.utf8_lower(piece)
            known = pc.is_in(word, pa.array((*MONTHS, *FULL_MONTHS)))
            month = pc.index_in(pc.utf8_slice_codeunits(word, 0, 3), pa.array(MONTHS))
            out["m"] = np.where(
                known.to_numpy(zero_copy_only=False), pc.fill_null(month, -1).to_numpy(zero_copy_only=False) + 1, 0
            )
        else:
            out[name] = pc.cast(piece, pa.int32()).to_numpy(zero_copy_only=False)
            if name == "y":
                short = pc.equal(pc.utf8_length(piece), 2).to_numpy(zero_copy_only=False)
                out["y"] = np.where(short, np.where(out["y"] < 70, 2000, 1900) + out["y"], out["y"])
    return out


def _days(year: np.ndarray, month: np.ndarray, day: np.ndarray) -> np.ndarray:
    """No day at all for the 31st of February, rather than some day in March."""
    right = (year >= 1900) & (year < 2200) & (month >= 1) & (month <= 12) & (day >= 1) & (day <= 31)
    months = ((np.where(right, year, 1970) - 1970) * 12 + np.where(right, month, 1) - 1).astype("datetime64[M]")
    days = months.astype("datetime64[D]") + (np.where(right, day, 1) - 1)
    right &= days.astype("datetime64[M]") == months
    return np.where(right, days, NEVER)


def day_or_month(column: pa.Array) -> tuple[int, int, int]:
    """How many values are written like 03/04/2025, how many can only start with the day, and with the month."""
    parts = _parts(trim(column), SLASHED)
    day, month = int((parts["a"] > 12).sum()), int((parts["b"] > 12).sum())
    return len(parts["at"]), day, month


def dates(column: pa.Array, day_first: bool = True, serial: bool = False) -> pa.Array:
    """The day as it is written. A time or a time zone after it changes nothing."""
    text = trim(column)
    out = np.full(len(text), NEVER, "datetime64[D]")
    for pattern in (ISO, SLASHED, NAMED, MONTH_NAMED, COMPACT):
        parts = _parts(text, pattern)
        at = parts["at"]
        if not len(at):
            continue
        if pattern is SLASHED:
            parts["d"], parts["m"] = (parts["a"], parts["b"]) if day_first else (parts["b"], parts["a"])
        out[at] = _days(parts["y"], parts["m"], parts["d"])
        if len(at) == len(text) - text.null_count:
            break
    if serial:
        days = pc.cast(_keep(text, pc.match_substring_regex(text, SERIAL)), pa.float64())
        held = days.is_valid().to_numpy(zero_copy_only=False)
        whole = np.floor(pc.fill_null(days, 0).to_numpy(zero_copy_only=False)).astype("int64")
        out = np.where(held, np.datetime64("1899-12-30") + whole, out)
    return pa.array(out, pa.date32())
