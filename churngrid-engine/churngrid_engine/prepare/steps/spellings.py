import re
from collections import Counter
from collections.abc import Mapping, Sequence

import polars as pl

from churngrid_engine.prepare.wording import label, many

from .kind import Step, StepKind

# Other words for the same thing, which case, spaces and punctuation do not explain (FR-55)
KNOWN = {
    "it": "technology",
    "tech": "technology",
    "info technology": "technology",
    "information technology": "technology",
    "legal": "law",
    "solicitors": "law",
    "healthcare": "health",
    "health care": "health",
    "construct": "construction",
    "food and drink": "hospitality",
    "hospitalty": "hospitality",
}
ALIKE = 0.8


# Longer texts are notes, and not one word spelt in several ways
LONGEST = 200


def spelt(values: pl.Series, step: Step) -> pl.Series:
    fix = {fix.was: fix.becomes.strip() or None for fix in step.fix}
    return values.replace_strict(list(fix), list(fix.values()), default=values, return_dtype=pl.String)


def plain(text: str) -> str:
    """Without capitals, double spaces, a full stop at the end or a dash between words. A+ and A- stay
    different."""
    spaced = " ".join(text.lower().replace("&", " and ").split())
    spaced = re.sub(r"(?<=[^\W\d_])[-_/.](?=[^\W\d_])", " ", spaced)
    return " ".join(spaced.split()).rstrip(".,;:") or text


def merged(counts: Mapping[str, int]) -> dict[str, str]:
    """Which spelling becomes which. The most frequent one stays. Of two that are as frequent, it is the one
    that is not all capitals or all small letters."""
    groups: dict[str, list[str]] = {}
    for text in _words(counts):
        groups.setdefault(KNOWN.get(plain(text), plain(text)), []).append(text)
    fix = {}
    for group in groups.values():
        kept = min(group, key=lambda text: (-counts[text], text.isupper() or text.islower(), text))
        fix |= {text: kept for text in group if text != kept}
    return dict(sorted(fix.items()))


def _words(counts: Mapping[str, int]) -> list[str]:
    return [text for text in counts if len(text) <= LONGEST]


def _pairs(text: str) -> Counter[str]:
    joined = plain(text).replace(" ", "")
    return Counter(joined[i : i + 2] for i in range(len(joined) - 1))


def alike(one: Counter[str], other: Counter[str]) -> float:
    """The share of letter pairs that two texts have in common (the Dice measure, FR-117)."""
    return 2 * (one & other).total() / max(1, one.total() + other.total())


def offered(counts: Mapping[str, int], fixed: Sequence[str]) -> dict[str, str]:
    """Rarer spellings that look much like a more frequent one. Only a person can say whether they are the
    same."""
    # Long lists of different values are names or codes, and not one word spelt in several ways
    done = set(fixed)
    left = sorted((t for t in _words(counts) if t not in done), key=lambda text: (-counts[text], text))[:300]
    pairs, digits = {t: _pairs(t) for t in left}, {t: re.findall(r"\d+", t) for t in left}
    out: dict[str, str] = {}
    for i, text in enumerate(left):
        for other in left[:i]:
            if other in out or digits[other] != digits[text] or counts[other] == counts[text]:
                continue
            if alike(pairs[text], pairs[other]) >= ALIKE:
                out[text] = other
                break
    return out


class Spellings(StepKind):
    def title(self, step, asked):
        return f"Tidy spellings in {label(step.column).lower()}"

    def why(self, step, seen):
        counts = seen.counts(step.column)
        # One that somebody keeps apart is in the list too, as becoming itself
        found = [fix.was for fix in step.fix if fix.was in counts and fix.was != fix.becomes]
        if not found:
            return "Every spelling stays as it is.", 0
        rows = sum(counts[was] for was in found)
        return f"{many(len(found), 'variation')} merged across {many(rows, 'row')}.", rows

    def show(self, step, seen):
        counts = seen.counts(step.column)
        fixed = {fix.was: fix.becomes for fix in step.fix}
        later = offered(counts, [was for was in counts if was in fixed])
        return {
            "changes": _changes(fixed, counts)[:1000],
            "offered": _changes(later, counts)[:100],
        }


def _changes(fix: Mapping[str, str], counts: Mapping[str, int]) -> list[dict[str, object]]:
    found = [{"was": was, "becomes": to, "rows": counts[was]} for was, to in fix.items() if counts.get(was)]
    return sorted(found, key=lambda change: -change["rows"])
