import re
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


def spelt(values: pl.Series, step: Step) -> pl.Series:
    return values.replace([fix.was for fix in step.fix], [fix.becomes for fix in step.fix])


def plain(text: str) -> str:
    """Without capitals, double spaces, a full stop at the end or a dash between words. A+ and A- stay
    different."""
    spaced = re.sub(r"\s*&\s*", " and ", text.lower())
    spaced = re.sub(r"(?<=[^\W\d_])[-_/.](?=[^\W\d_])", " ", spaced)
    return re.sub(r"\s+", " ", spaced).strip().rstrip(".,;:") or text


def merged(counts: Mapping[str, int]) -> dict[str, str]:
    """Which spelling becomes which. The most frequent one stays. Of two that are as frequent, it is the one
    that is not all capitals or all small letters."""
    groups: dict[str, list[str]] = {}
    for text in counts:
        groups.setdefault(KNOWN.get(plain(text), plain(text)), []).append(text)
    fix = {}
    for group in groups.values():
        kept = min(group, key=lambda text: (-counts[text], text.isupper() or text.islower(), text))
        fix |= {text: kept for text in group if text != kept}
    return dict(sorted(fix.items()))


def _pairs(text: str) -> list[str]:
    joined = text.replace(" ", "")
    return [joined[i : i + 2] for i in range(len(joined) - 1)]


def alike(one: str, other: str) -> float:
    """The share of letter pairs that two texts have in common (the Dice measure, FR-117)."""
    a, b = _pairs(one), _pairs(other)
    left = list(b)
    common = 0
    for pair in a:
        if pair in left:
            left.remove(pair)
            common += 1
    return 2 * common / max(1, len(a) + len(b))


def offered(counts: Mapping[str, int], fixed: Sequence[str]) -> dict[str, str]:
    """Rarer spellings that look much like a more frequent one. Only a person can say whether they are the
    same."""
    # Long lists of different values are names or codes, and not one word spelt in several ways
    left = sorted(
        (text for text in counts if text not in set(fixed)), key=lambda text: (-counts[text], text)
    )[:300]
    out = {}
    for i, text in enumerate(left):
        digits = re.findall(r"\d+", text)
        for other in left[:i]:
            if other in out or re.findall(r"\d+", other) != digits or counts[other] == counts[text]:
                continue
            if alike(plain(text), plain(other)) >= ALIKE:
                out[text] = other
                break
    return out


class Spellings(StepKind):
    def wants(self, step, asked):
        return []

    def title(self, step, asked):
        return f"Tidy spellings in {label(step.column).lower()}"

    def why(self, step, seen):
        counts = seen.counts(step.column)
        found = [fix.was for fix in step.fix if fix.was in counts]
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
