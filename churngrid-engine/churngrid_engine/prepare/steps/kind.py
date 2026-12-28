"""What every kind of step can say about itself. A kind that has nothing to say about something leaves it
out."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

import numpy as np
import polars as pl
from churngrid_contract.models import Fact

if TYPE_CHECKING:
    from churngrid_engine.prepare.at import At
    from churngrid_engine.prepare.looking import Seen
    from churngrid_engine.prepare.records import Asked
    from churngrid_engine.prepare.tables import Want

# Any of the classes that the contract makes for a step
type Step = Any
type Column = np.ndarray | pl.Series


class StepKind:
    # Whether what it is worked out from says itself since when it is so
    dated = False

    def wants(self, step: Step, asked: Asked) -> list[Want]:
        """Columns it reads: of its own table when it names one, and of the main table when it does not."""
        return []

    def fact(self, step: Step, asked: Asked) -> Fact | None:
        """What it works out. None when what it needs is left out or was never there."""
        return None

    def facts(self, step: Step, asked: Asked) -> list[Fact]:
        """For a kind that works out more than one. Each has a key of its own."""
        made = self.fact(step, asked)
        return [made] if made else []

    def work(self, step: Step, at: At) -> Column:
        """The fact, for each record and day. An unknown number is NaN."""
        raise NotImplementedError

    def work_one(self, step: Step, made: Fact, at: At) -> Column:
        """One of its facts."""
        return self.work(step, at)

    def title(self, step: Step, asked: Asked) -> str:
        raise NotImplementedError

    def why(self, step: Step, seen: Seen) -> tuple[str, int | None]:
        """The reason in words, and how many rows or values it changes."""
        raise NotImplementedError

    def show(self, step: Step, seen: Seen) -> Mapping[str, Any]:
        """What it does to real rows, apart from the facts it works out."""
        return {}


def fact(step: Step, key: str, label: str, table: str, **more: Any) -> Fact:
    return Fact.model_validate(
        {
            "key": key,
            "label": label[:200],
            "kind": "number",
            "unit": "none",
            "table": table,
            "column": None,
            "step": step.id,
            "known_from": None,
            **more,
        }
    )
