"""Whether contact was followed by more staying (FR-145, FR-146).

Each contact is compared with similar records that nobody had contacted. Both sides are followed from the same
day, two weeks after the contact, when both were still there. Whoever is contacted after that day still counts
as not contacted. Leaving them out would remove records that had stayed, and flatter the contacts."""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

import numpy as np
import polars as pl

from churngrid_engine.facts import HAPPENED, RECORD

# Up to this many similar records for each contact, and how close their chance is, in log-odds
EACH, NEAR = 3, 0.35
# A score this many days old says little about the day of a contact
STALE = 45
SETTLE = 14
# Fewer contacts, or fewer known to have left on both sides together, are too few for an answer
CONTACTS, LEFT = 30, 10


@dataclass(frozen=True)
class Contact:
    id: str
    record: str
    at: date
    kind: str


@dataclass(frozen=True)
class Run:
    as_of: date
    # `probability` for each record
    scores: Callable[[], pl.DataFrame]


@dataclass(frozen=True)
class Pair:
    contact: Contact
    chance: float
    left: bool
    # The similar ones: who, their chance, and whether they left
    others: tuple[str, ...]
    chances: tuple[float, ...]
    others_left: tuple[bool, ...]


def odds(chance: np.ndarray) -> np.ndarray:
    held = np.clip(chance, 1e-4, 0.9999)
    return np.log(held / (1 - held))


def compare(
    contacts: Sequence[Contact], runs: Sequence[Run], records: pl.DataFrame, horizon: int, until: date
) -> tuple[list[Pair], dict[str, int]]:
    """`until` is the day the data goes up to. Of runs on one day, the last one given is used."""
    not_used = dict.fromkeys(("early", "repeated", "not_scored", "already_left", "alone"), 0)
    window = timedelta(days=horizon)
    happened = dict(records.select(RECORD, HAPPENED).iter_rows())
    called: dict[str, list[date]] = {}
    for contact in contacts:
        called.setdefault(contact.record, []).append(contact.at)
    days = {run.as_of: at for at, run in enumerate(runs)}
    chosen: dict[int, list[Contact]] = {}
    used: dict[str, date] = {}
    for contact in sorted(contacts, key=lambda c: (c.at, c.id)):
        last = used.get(contact.record)
        if last and contact.at - last < window:
            not_used["repeated"] += 1
            continue
        used[contact.record] = contact.at
        if contact.at + timedelta(days=SETTLE) + window > until:
            not_used["early"] += 1
            continue
        near = [day for day in days if timedelta(0) <= contact.at - day <= timedelta(days=STALE)]
        if near:
            chosen.setdefault(days[max(near)], []).append(contact)
        else:
            not_used["not_scored"] += 1

    pairs = []
    for at in sorted(chosen):
        # What is gone from the data cannot be followed, on either side
        pool = _Pool(runs[at].scores().filter(pl.col(RECORD).is_in(list(happened))), happened)
        for contact in chosen[at]:
            found = pool.pair(contact, called, window)
            if isinstance(found, str):
                not_used[found] += 1
            else:
                pairs.append(found)
    return pairs, not_used


class _Pool:
    """Everybody in one run, in the order of their chance."""

    def __init__(self, scores: pl.DataFrame, happened: Mapping[str, date | None]) -> None:
        scores = scores.sort("probability", RECORD)
        self.who = scores[RECORD].to_list()
        self.chance = scores["probability"].to_numpy()
        self.odds = odds(self.chance)
        self.place = {record: at for at, record in enumerate(self.who)}
        self.happened = happened

    def gone(self, record: str, day: date) -> bool:
        left = self.happened[record]
        return left is not None and left <= day

    def pair(self, contact: Contact, called: Mapping[str, list[date]], window: timedelta) -> Pair | str:
        me = self.place.get(contact.record)
        if me is None:
            return "not_scored"
        start = contact.at + timedelta(days=SETTLE)
        if self.gone(contact.record, start):
            return "already_left"
        others: list[int] = []
        for at in self._nearest(me):
            who = self.who[at]
            if self.gone(who, start) or any(
                contact.at - window < day <= start for day in called.get(who, ())
            ):
                continue
            others.append(at)
            if len(others) == EACH:
                break
        if not others:
            return "alone"
        end = start + window
        return Pair(
            contact,
            float(self.chance[me]),
            self.gone(contact.record, end),
            tuple(self.who[at] for at in others),
            tuple(float(self.chance[at]) for at in others),
            tuple(self.gone(self.who[at], end) for at in others),
        )

    def _nearest(self, me: int):
        """Outwards from one place, the closest chance first, as far as counts as similar."""
        below, above, mine = me - 1, me + 1, self.odds[me]
        while True:
            down = mine - self.odds[below] if below >= 0 else math.inf
            up = self.odds[above] - mine if above < len(self.odds) else math.inf
            if min(down, up) > NEAR:
                return
            if down < up:
                yield below
                below -= 1
            else:
                yield above
                above += 1


def effect(pairs: Sequence[Pair]) -> dict[str, Any]:
    """The difference in the share that left, and where it should be 19 times in 20."""
    n = len(pairs)
    if not n:
        nothing = ("contacted", "similar", "before", "similar_before", "difference", "low", "high")
        return {"contacts": 0, "left": 0, **dict.fromkeys(nothing), "answer": "too_early"}
    left = sum(pair.left for pair in pairs)
    contacted = left / n
    # What each similar one counts for. One with a slightly smaller chance than the contacted one counts for a
    # little more, or calling the riskiest first would look as if it made them leave
    counts = [
        (who, gone, pair.chance / chance / len(pair.others) / n)
        for pair in pairs
        for who, chance, gone in zip(pair.others, pair.chances, pair.others_left, strict=True)
    ]
    similar = sum(share for _, gone, share in counts if gone)
    whole = sum(share for _, _, share in counts)
    # One record can stand beside many contacts, so what it adds is taken together before it is squared
    parts: dict[str, float] = {}
    for pair in pairs:
        parts[pair.contact.record] = parts.get(pair.contact.record, 0) - (pair.left - contacted) / n
    for who, gone, share in counts:
        parts[who] = parts.get(who, 0) + (gone - similar / whole) * share
    # One more on each side, or nobody leaving would seem to be certain
    doubt = sum(part**2 for part in parts.values()) + 1 / n**2 + sum(share**2 for _, _, share in counts) / n
    difference = similar - contacted
    wide = 1.96 * math.sqrt(doubt)
    low, high = max(-1.0, difference - wide), min(1.0, difference + wide)
    if n < CONTACTS or (contacted + similar) * n < LEFT:
        answer = "too_early"
    elif low > 0:
        answer = "more_staying"
    else:
        answer = "more_leaving" if high < 0 else "no_clear_difference"
    return {
        "contacts": n,
        "left": left,
        "contacted": contacted,
        "similar": similar,
        "before": float(np.mean([pair.chance for pair in pairs])),
        "similar_before": float(np.mean([np.mean(pair.chances) for pair in pairs])),
        "difference": difference,
        "low": low,
        "high": high,
        "answer": answer,
    }
