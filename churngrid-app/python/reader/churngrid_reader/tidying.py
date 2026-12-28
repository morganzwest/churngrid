"""When two IDs or two names are the same (FR-114, FR-115). An engine has to do it in the same way, so the examples
in `packages/contract/src/tidy.json` are for both."""

import re
import unicodedata

# In Salesforce the case of a letter carries meaning
_CASED = re.compile(r"(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?:[A-Za-z0-9]{15}|[A-Za-z0-9]{18})")
_OTHER = re.compile(r"[\W_]+")
_ZEROS = re.compile(r"(^|[^0-9])0+(?=[0-9])")
_LEGAL = re.compile(
    r"(^| )(limited|ltd|llp|lp|plc|incorporated|inc|corporation|corp|company|co|cic|gmbh|bv|sarl|srl|pty)(?= |$)"
)
_THE = re.compile(r"^ *the ")
_DIGITS = frozenset("0123456789")
# Longer than any ID in the contract. It is some text that got into the column
_LONGEST_ID = 200
# Written where there is no ID. Whoever had one of these as their own would get the rows of all without one
_NO_ID = frozenset(("n/a", "#n/a", "na", "n.a.", "n/k", "none", "nil", "null", "unknown", "not known", "tbc", "tba"))


def is_id(given: str) -> bool:
    return any(c.isalnum() for c in given) and given.lower() not in _NO_ID


def tidy_id(given: str) -> str:
    """Without capitals, leading zeros, spaces and punctuation. A gap between two digits stays: 1-23 is not 12-3."""
    if len(given) > _LONGEST_ID or _CASED.fullmatch(given):
        return given
    text = unicodedata.normalize("NFKC", given).lower()

    def gap(found: re.Match[str]) -> str:
        before, after = text[found.start() - 1 : found.start()], text[found.end() : found.end() + 1]
        return "-" if before in _DIGITS and after in _DIGITS else ""

    return _ZEROS.sub(r"\1", _OTHER.sub(gap, text)) or given


def tidy_name(given: str) -> str:
    """Without capitals, accents, punctuation, "the" and words such as Ltd."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", given) if not unicodedata.combining(c))
    plain = re.sub("['\u2019.]", "", plain.lower().replace("&", " and "))
    plain = _OTHER.sub(" ", plain).strip()
    short = " ".join(_THE.sub("", _LEGAL.sub(" ", plain)).split())
    return short or plain
