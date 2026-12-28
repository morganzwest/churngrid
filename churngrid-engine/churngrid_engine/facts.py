"""What preparing hands to training and scoring. Neither side knows more of the other than this."""

from dataclasses import dataclass
from datetime import date

import polars as pl
from churngrid_contract.models import Fact

# Part of every dataset and model. Raise it when any step changes its answer
PREPARE_VERSION = 1

RECORD = "record_id"
AS_OF = "as_of"
# Whether the outcome came within the question's window. Only in rows to learn from
OUTCOME = "outcome"
# The day the outcome happened, blank if it has not. Only with dated outcomes, to ask about other windows
HAPPENED = "happened"


@dataclass(frozen=True)
class Facts:
    """One row for each record and reference date, sorted by both.

    Each fact has a column named by its key: Float64 for `number`, 0 or 1 as Float64 for `yes_no`, and String
    for `category`. Unknown is null, and never NaN or an empty string.
    """

    facts: tuple[Fact, ...]
    rows: pl.DataFrame


@dataclass(frozen=True)
class History(Facts):
    """Rows to learn from (FR-62). `rows` also has OUTCOME, a Boolean without blanks."""

    horizon: int
    # The day the newest copy was made. Nothing after it is known
    today: date
    # Whether reference dates can be used to test on later months (FR-69)
    dated: bool
