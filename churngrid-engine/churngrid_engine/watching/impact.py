"""Whether contact was followed by more staying (FR-145, FR-146).

Each contact is compared with similar records that nobody had contacted. Both sides are followed from the same
day, two weeks after the contact, when both were still there and nobody knew that they would leave. Hardly
anybody calls a client who has given notice, so beside those any contact would seem to help. Whoever is
contacted after that day still counts as not contacted. Leaving them out would remove records that had stayed,
and flatter the contacts."""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from statistics import NormalDist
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

NOT_USED = (
    "early",
    "repeated",
    "not_scored",
    "already_left",
    "leaving",
    "no_copy",
    "gone_from_data",
    "alone",
)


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


# A chance is held this far from certain, or it would have no odds
LEAST = 1e-4


def odds(chance: np.ndarray) -> np.ndarray:
    held = np.clip(chance, LEAST, 1 - LEAST)
    return np.log(held / (1 - held))


def compare(
    contacts: Sequence[Contact],
    runs: Sequence[Run],
    records: pl.DataFrame,
    horizon: int,
    since: date,
    until: date,
) -> tuple[list[Pair], dict[str, int]]:
    """`records` says on which day each left, and from when on that may have been `known`. `since` is
    the day of the oldest copy, and `until` the day the data goes up to. Of runs on one day, the last one
    given is used."""
    not_used = dict.fromkeys(NOT_USED, 0)
    window = timedelta(days=horizon)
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
        # Said first, because `since` may only be the oldest copy that these runs needed
        if not near:
            not_used["not_scored"] += 1
        elif contact.at + timedelta(days=SETTLE) < since:
            not_used["no_copy"] += 1
        else:
            chosen.setdefault(days[max(near)], []).append(contact)

    pairs = []
    for at in sorted(chosen):
        pool = _Pool(runs[at].scores(), records, contacts, window)
        for contact in chosen[at]:
            found = pool.pair(contact)
            if isinstance(found, str):
                not_used[found] += 1
            else:
                pairs.append(found)
    return pairs, not_used


class _Pool:
    """Everybody in one run who can be compared, in the order of their chance."""

    def __init__(
        self,
        scores: pl.DataFrame,
        records: pl.DataFrame,
        contacts: Sequence[Contact],
        window: timedelta,
    ) -> None:
        # What is gone from the data cannot be followed, on either side
        self.lost = set(scores[RECORD]) - set(records[RECORD])
        scores = scores.join(records, on=RECORD).sort("probability", RECORD)
        self.who = scores[RECORD].to_list()
        self.chance = scores["probability"].to_numpy()
        self.odds = odds(self.chance)
        self.place = {record: at for at, record in enumerate(self.who)}
        self.left, self.known = (
            np.array([(day or date.max).toordinal() for day in scores[column]])
            for column in (HAPPENED, "known")
        )
        here = [each for each in contacts if each.record in self.place]
        self.called = np.array([self.place[each.record] for each in here], dtype=np.int64)
        self.called_on = np.array([each.at.toordinal() for each in here], dtype=np.int64)
        self.window = window
        self.free: dict[date, np.ndarray] = {}

    def gone(self, at: int, day: date) -> bool:
        return bool(self.left[at] <= day.toordinal())

    def _free(self, day: date) -> np.ndarray:
        """Who can stand beside somebody contacted on this day: still there two weeks later, with nobody
        knowing better, and not contacted themselves. Worked out once for each day, or a mailing to everybody
        would take hours to compare."""
        start = (day + timedelta(days=SETTLE)).toordinal()
        free = (self.left > start) & (self.known > start)
        lately = (self.called_on > (day - self.window).toordinal()) & (self.called_on <= start)
        free[self.called[lately]] = False
        return np.flatnonzero(free)

    def pair(self, contact: Contact) -> Pair | str:
        me = self.place.get(contact.record)
        if me is None:
            return "gone_from_data" if contact.record in self.lost else "not_scored"
        start = contact.at + timedelta(days=SETTLE)
        if self.gone(me, start):
            return "already_left"
        if self.known[me] <= start.toordinal():
            return "leaving"
        if contact.at not in self.free:
            self.free[contact.at] = self._free(contact.at)
        others = self._nearest(me, self.free[contact.at])
        if not others:
            return "alone"
        end = start + self.window
        return Pair(
            contact,
            float(self.chance[me]),
            self.gone(me, end),
            tuple(self.who[at] for at in others),
            tuple(float(self.chance[at]) for at in others),
            tuple(self.gone(at, end) for at in others),
        )

    def _nearest(self, me: int, free: np.ndarray) -> list[int]:
        """Outwards from one place, the closest chance first, as far as counts as similar."""
        above, mine = int(np.searchsorted(free, me)), self.odds[me]
        below = above - 1
        others: list[int] = []
        while len(others) < EACH:
            down = mine - self.odds[free[below]] if below >= 0 else math.inf
            up = self.odds[free[above]] - mine if above < len(free) else math.inf
            if min(down, up) > NEAR:
                break
            if down < up:
                others.append(int(free[below]))
                below -= 1
            else:
                others.append(int(free[above]))
                above += 1
        return others


def effect(pairs: Sequence[Pair], answers: int = 1) -> dict[str, Any]:
    """The difference in the share that left, and where it should be 19 times in 20. With several `answers`
    side by side, that is how often all of them are right together."""
    n = len(pairs)
    if not n:
        nothing = ("contacted", "similar", "before", "similar_before", "difference", "low", "high")
        return {"contacts": 0, "left": 0, **dict.fromkeys(nothing), "answer": "too_early"}
    left = sum(pair.left for pair in pairs)
    contacted = left / n
    # What each similar one counts for. One with a slightly smaller chance than the contacted one counts for a
    # little more, or calling the riskiest first would look as if it made them leave
    counts = [
        (who, gone, max(pair.chance, LEAST) / max(chance, LEAST) / len(pair.others) / n)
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
    # With a few contacts, what the similar ones count for can come to more than everybody
    similar = min(1.0, similar)
    difference = similar - contacted
    wide = NormalDist().inv_cdf(1 - 0.025 / answers) * math.sqrt(doubt)
    low, high = max(-1.0, difference - wide), min(1.0, difference + wide)
    if n < CONTACTS or left + similar * n < LEFT - 1e-9:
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
