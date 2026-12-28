"""Rows with a known answer. The companies are numbers, and what makes them leave is written here."""

import dataclasses
import math
from datetime import date, timedelta

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD, History

TODAY = date(2026, 6, 15)
DATASET = "d" * 64


def quiet(_: int, __: str | None = None) -> None:
    pass


def fact(key: str, label: str, kind: str = "number", unit: str = "none") -> Fact:
    return Fact(
        key=key, label=label, kind=kind, unit=unit, table=None, column=None, step=None, known_from=None
    )


FACTS = (
    fact("tickets", "Tickets in last 90 days", unit="count"),
    fact("late", "Average days late", unit="days"),
    fact("fee", "Monthly fee", unit="money"),
    fact("direct_debit", "Pays by direct debit", "yes_no"),
    fact("sector", "Sector", "category"),
)
SECTORS = ("Care", "Retail", "Building", "Law")


def months(last: date, many: int) -> list[date]:
    at = last.year * 12 + last.month - 1
    return [date((at - i) // 12, (at - i) % 12 + 1, 1) for i in range(many - 1, -1, -1)]


def push_of(tickets, late, fee, debit, sector) -> np.ndarray:
    """What really drives leaving. The fee has nothing to do with it."""
    known = np.nan_to_num(late, nan=12.0)
    return (
        0.45 * (tickets - 3)
        + 0.07 * (known - 8)
        - 0.9 * (debit - 0.6)
        + np.where(sector == "Retail", 0.8, 0.0)
    )


def one_window(made: History) -> History:
    """The same without the days they left, so that only the question's own window is learned."""
    return dataclasses.replace(made, rows=made.rows.drop(HAPPENED))


def asked(made: History, method: str) -> History:
    """Only the quickest method learns the other windows too, so that the tests are soon done."""
    return made if method == "logistic_regression" else one_window(made)


def history(
    records: int = 600,
    monthly: float = 0.03,
    seed: int = 1,
    horizon: int = 90,
    strength: float = 1.0,
    dates: int = 24,
    today: date = TODAY,
) -> History:
    """Each month a record leaves with a chance that its facts decide, and a new one takes its place."""
    r = np.random.default_rng(seed)
    first_row = date.fromordinal(today.toordinal() - horizon).replace(day=1)
    asked = months(first_row, dates)
    every = months(today.replace(day=1), (today.year - asked[0].year) * 12 + today.month - asked[0].month + 1)
    base = math.log(monthly / (1 - monthly))

    def new(many: int) -> tuple[np.ndarray, ...]:
        fee = np.round(np.exp(r.normal(6, 0.6, many)), 2)
        return r.choice(SECTORS, many), fee, (r.random(many) < 0.6).astype(float), r.gamma(2.0, 1.5, many)

    who, after = np.arange(records), records
    sector, fee, debit, usual = new(records)
    gone: dict[int, date] = {}
    out = []
    for number, at in enumerate(every):
        tickets = r.poisson(usual).astype(float)
        late = np.where(r.random(records) < 0.15, np.nan, np.round(r.gamma(2.0, 5.0, records), 1))
        if at in asked:
            facts = {"tickets": tickets, "late": late, "fee": fee, "direct_debit": debit, "sector": sector}
            out.append(pl.DataFrame({"number": who, AS_OF: [at] * records, **facts}))
        pushed = base + strength * push_of(tickets, late, fee, debit, sector)
        leaves = np.flatnonzero(r.random(records) < 1 / (1 + np.exp(-pushed)))
        # Some day in the month after this one
        end = every[number + 1] if number + 1 < len(every) else today
        days = r.integers(1, max(2, end.toordinal() - at.toordinal()), len(leaves))
        gone |= {int(who[i]): at + timedelta(days=int(d)) for i, d in zip(leaves, days, strict=True)}
        for old, fresh in zip((sector, fee, debit, usual), new(len(leaves)), strict=True):
            old[leaves] = fresh
        who = who.copy()
        who[leaves] = np.arange(after, after + len(leaves))
        after += len(leaves)
    rows = pl.concat(out)
    happened = pl.Series(HAPPENED, [gone.get(i) for i in rows["number"]], dtype=pl.Date)
    ends = pl.col(AS_OF).dt.offset_by(f"{horizon}d")
    rows = (
        rows.select(
            ("DEMO-" + pl.col("number").cast(pl.String).str.zfill(5)).alias(RECORD),
            AS_OF,
            *(fact.key for fact in FACTS),
        )
        .with_columns(pl.col("late").fill_nan(None), happened)
        .with_columns((pl.col(HAPPENED) <= ends).fill_null(False).alias(OUTCOME))
        .sort(RECORD, AS_OF)
    )
    return History(facts=FACTS, rows=rows, horizon=horizon, today=today, dated=True)
