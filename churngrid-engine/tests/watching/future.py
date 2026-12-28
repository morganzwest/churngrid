"""A made-up company cut off at one day, together with what happened after it."""

import dataclasses
from datetime import date, timedelta

import polars as pl
from models.made_up import history

from churngrid_engine.facts import AS_OF, HAPPENED, OUTCOME, RECORD, Facts, History

TODAY = date(2026, 6, 1)


def cut_off(records: int, seed: int, monthly: float = 0.03) -> tuple[History, Facts, pl.DataFrame]:
    """What is known today, everybody's facts today, and the day each of them really left."""
    whole = history(
        records, monthly=monthly, seed=seed, horizon=30, dates=29, today=TODAY + timedelta(days=185)
    )
    known = whole.rows.filter(pl.col(AS_OF).dt.offset_by("90d") <= TODAY).with_columns(
        pl.when(pl.col(HAPPENED) <= TODAY).then(HAPPENED).alias(HAPPENED)
    )
    known = known.with_columns(
        (pl.col(HAPPENED) <= pl.col(AS_OF).dt.offset_by("90d")).fill_null(False).alias(OUTCOME)
    )
    today = whole.rows.filter(pl.col(AS_OF) == TODAY)
    past = dataclasses.replace(whole, rows=known, horizon=90, today=TODAY)
    return past, Facts(whole.facts, today.drop(OUTCOME, HAPPENED)), today.select(RECORD, HAPPENED)
