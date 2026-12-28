"""Words made out of the names that columns and tables have. No question's own words are known here, so
nothing says "client" or "leave"."""

import re
from datetime import date


def label(name: str) -> str:
    """monthly_fee and monthlyFee both read as Monthly fee."""
    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", name)
    plain = re.sub(r"[_-]+", " ", spaced).strip().lower()
    # A name of nothing but signs stays as it is
    return plain[:1].upper() + plain[1:] or name


def one_of(name: str) -> str:
    """employees and number_of_employees read as employee."""
    if found := re.search(r"employee|seat|user|licen[cs]e", name, re.IGNORECASE):
        return found[0].lower()
    if re.search(r"staff|headcount", name, re.IGNORECASE):
        return "employee"
    return singular(label(name).lower())


def singular(words: str) -> str:
    return re.sub(r"(?<=[a-rt-z])s$", "", words)


def many(number: int, one: str, more: str | None = None) -> str:
    return f"{number:,} {one if number == 1 else more or one + 's'}"


def listed(names: list[str], most: int = 4) -> str:
    """a, b and 3 more"""
    if len(names) > most:
        return f"{', '.join(names[: most - 1])} and {len(names) - most + 1} more"
    return " and ".join([", ".join(names[:-1]), names[-1]] if len(names) > 1 else names)


def day(when: date) -> str:
    return f"{when.day} {when:%B %Y}"
