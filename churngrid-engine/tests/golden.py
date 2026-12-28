"""The prototype's facts, read back as tables and messages."""

import json
from datetime import date
from pathlib import Path
from typing import Any

import polars as pl
from churngrid_contract.models import DataMap, Link, Recipe

from churngrid_engine.prepare import Asked
from churngrid_engine.prepare.tables import Table, frame_of, held

CASES: list[dict[str, Any]] = json.loads((Path(__file__).parent / "golden.json").read_text("utf-8"))["cases"]
STAFFED, LATE, DEALS, SMALL = CASES


def frame(table: dict[str, Any], rows: list[list[Any]] | None = None) -> pl.DataFrame:
    """As a copy holds it: days are days, and the others are what the reader made of them."""
    names = [c["name"] for c in table["columns"]]
    types = {c["name"]: c["type"] for c in table["columns"]}
    made = frame_of(
        [dict(zip(names, row, strict=True)) for row in (table["rows"] if rows is None else rows)], types
    )
    return made.with_columns(pl.col(c).str.to_date() for c, kind in types.items() if kind == "date")


def tables(case: dict[str, Any], taken: date | None = None) -> dict[str, Table]:
    return {
        t["table"]: held(
            t["table"],
            t["name"],
            {c["name"]: c["type"] for c in t["columns"]},
            [(taken or date.fromisoformat(case["today"]), frame(t))],
        )
        for t in case["tables"]
    }


def asked(case: dict[str, Any], **changed: Any) -> Asked:
    given = {
        "today": date.fromisoformat(case["today"]),
        "map": DataMap.model_validate(case["map"]),
        "recipe": Recipe.model_validate(case["recipe"]),
        "tables": tables(case),
        "names": {n["table"]: [Link.model_validate(x) for x in n["links"]] for n in case["names"]},
    }
    return Asked(**{**given, **changed})
