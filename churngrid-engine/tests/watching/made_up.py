"""A made-up company whose people call some clients each month, where it is known whether calling helps."""

from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import polars as pl

from churngrid_engine.facts import HAPPENED, RECORD
from churngrid_engine.watching.impact import Contact, Run

START = date(2025, 1, 1)
HORIZON = 90


@dataclass(frozen=True)
class Company:
    contacts: list[Contact]
    runs: list[Run]
    records: pl.DataFrame
    since: date
    until: date


def company(
    seed: int,
    helps: float = 0.0,
    clients: int = 400,
    calls: int = 15,
    whim: float = 0.0,
    monthly: float = 0.03,
    months: int = 18,
    notice: float = 0.0,
    copied: int = 1,
    since: int = 0,
) -> Company:
    """`helps` is the share of the risk that a call takes away, for 90 days. Every score is exactly right,
    apart from what a call changes. The riskiest are called first, unless on a `whim`. This share of those
    who leave gives `notice` 60 days before, and nobody calls them from then on. The data is `copied` once in
    this many days, and copies from before `since` are gone."""
    r = np.random.default_rng(seed)
    base = np.log(monthly / (1 - monthly))
    who, after = np.arange(clients), clients
    usual = base + r.normal(0, 0.8, clients)
    calmer = np.full(clients, -1)
    leaving: list[date | None] = [None] * clients
    left: dict[int, date | None] = {}
    said: dict[int, date] = {}
    contacts: list[Contact] = []
    runs: list[Run] = []
    for month in range(months):
        day = START + timedelta(days=30 * month)
        for i, last in enumerate(leaving):
            if last and last <= day:
                who = who.copy()
                who[i], usual[i], calmer[i], leaving[i] = after, base + r.normal(0, 0.8), -1, None
                after += 1
        now = usual + r.normal(0, 0.3, clients)
        risk = 1 / (1 + np.exp(-now))
        chance = 1 - (1 - risk) ** 3
        scores = pl.DataFrame({RECORD: [f"C-{i:05}" for i in who], "probability": chance})
        runs.append(Run(day, lambda scores=scores: scores))
        order = np.argsort(-now - whim * r.normal(0, 1, clients))
        chosen = [i for i in order if calmer[i] < month and not leaving[i]][:calls]
        on = {int(i): int(r.integers(0, 25)) for i in chosen}
        leaves = np.where(calmer >= month, r.random(clients) < risk * (1 - helps), r.random(clients) < risk)
        leaves &= np.array([last is None for last in leaving])
        when = r.integers(1, 31, clients)
        for i, d in on.items():
            if leaves[i] and when[i] <= d:
                continue
            # Called while still there. From then on the risk is smaller
            leaves[i] = leaves[i] and r.random() >= helps
            calmer[i] = month + 2
            contacts.append(
                Contact(f"{month}/{who[i]}", f"C-{who[i]:05}", day + timedelta(days=d), "Call the client")
            )
        for i in range(clients):
            left.setdefault(int(who[i]), None)
        gone = np.flatnonzero(leaves)
        who = who.copy()
        for i in gone:
            left[int(who[i])] = said[int(who[i])] = day + timedelta(days=int(when[i]))
            if notice and r.random() < notice:
                left[int(who[i])] = leaving[i] = day + timedelta(days=int(when[i]) + 60)
                continue
            who[i], usual[i], calmer[i] = after, base + r.normal(0, 0.8), -1
            after += 1

    def known(who: int) -> date | None:
        if who not in said:
            return None
        copies_before = ((said[who] - START).days - 1) // copied
        return START + timedelta(days=max(since, copies_before * copied + 1))

    records = pl.DataFrame(
        {
            RECORD: [f"C-{i:05}" for i in left],
            HAPPENED: list(left.values()),
            "known": [known(i) for i in left],
        },
        schema_overrides={HAPPENED: pl.Date, "known": pl.Date},
    )
    return Company(
        contacts, runs, records, START + timedelta(days=since), START + timedelta(days=30 * months)
    )
