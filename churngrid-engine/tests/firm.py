"""A small made-up firm whose recipe has every kind of step, for tests that change what its tables hold."""

from collections.abc import Mapping, Sequence
from datetime import date, timedelta
from types import MappingProxyType, SimpleNamespace
from typing import Any

import polars as pl
from churngrid_contract.models import DataMap, Link, OneRecord, Recipe

from churngrid_engine.facts import RECORD
from churngrid_engine.prepare import Asked, Own, Ready
from churngrid_engine.prepare.tables import frame_of, held

CLIENTS, BILLS, DETAILS, CALLS = (f"tbl_{'0' * 25}{i}" for i in range(1, 5))
type Row = dict[str, Any]
type Copies = Sequence[tuple[date, Sequence[Row]]]

SHAPES: dict[str, tuple[str, dict[str, str]]] = {
    CLIENTS: (
        "Clients",
        {
            "id": "id",
            "name": "text",
            "sector": "category",
            "staff": "number",
            "since": "date",
            "months": "number",
            "fee": "number",
            "ref": "id",
            "renews": "yes_no",
            "reason": "category",
            "left": "date",
        },
    ),
    BILLS: (
        "Bills",
        {
            "ref": "id",
            "sent": "date",
            "due": "date",
            "paid": "date",
            "amount": "number",
            "status": "category",
        },
    ),
    DETAILS: ("Details", {"ref": "id", "tier": "category", "sites": "number", "debit": "yes_no"}),
    CALLS: ("Calls", {"firm": "text", "on": "date", "minutes": "number"}),
}


def data_map(**changed: Any) -> DataMap:
    uses = {"id": "show", "name": "show", "since": "role", "months": "role", "ref": "show"}
    uses |= {"left": "role", "reason": "after"}
    return DataMap.model_validate(
        {
            "main": CLIENTS,
            "id": "id",
            "name": "name",
            "owner": None,
            "start": "since",
            "term": "months",
            "money": "fee",
            "outcome": {"kind": "date", "column": "left", "at": None},
            "columns": [{"name": c, "use": uses.get(c, "use")} for c in SHAPES[CLIENTS][1]],
            "joins": [
                join(BILLS, "ref", "ref", "sent"),
                join(DETAILS, "ref", "ref", None),
                {**join(CALLS, "firm", "name", "on"), "by": "name"},
            ],
            **changed,
        }
    )


def join(table: str, column: str, main: str, dated: str | None) -> dict[str, Any]:
    return {
        "table": table,
        "by": "id",
        "column": column,
        "main": main,
        "date": dated,
        "single": dated is None,
        "on": True,
    }


STEPS: list[dict[str, Any]] = [
    {"kind": "dedupe"},
    {"kind": "tidy_ids"},
    {"kind": "dates"},
    {"kind": "spellings", "column": "sector", "fix": [{"was": "tech", "becomes": "Technology"}]},
    {"kind": "blanks"},
    *({"kind": "join", "table": table} for table in (BILLS, DETAILS, CALLS)),
    {"kind": "tenure"},
    {"kind": "renewal"},
    {"kind": "ratio", "over": "fee", "under": "staff"},
    {"kind": "late", "table": BILLS, "due": "due", "paid": "paid", "days": 180, "status": "status"},
    {"kind": "count", "table": BILLS, "days": 90},
    {"kind": "trend", "table": BILLS, "days": 90},
    {"kind": "since", "table": BILLS},
    {"kind": "mean", "table": BILLS, "column": "amount", "days": 90},
    {"kind": "lookup", "table": DETAILS, "column": "tier"},
    {"kind": "lookup", "table": DETAILS, "column": "sites"},
    {"kind": "lookup", "table": DETAILS, "column": "debit"},
    {"kind": "count", "table": CALLS, "days": 30},
    {"kind": "mean", "table": CALLS, "column": "minutes", "days": 90},
]


def of_others(row: Row, dated: str, until: date, every: int = 300) -> list[Row]:
    """The same row again and again, so that its table can speak for all of the time. With somebody in it that
    nobody knows."""
    days = [until - timedelta(days=n) for n in range(1, 4000, every)]
    return [{**row, dated: day} for day in days]


def recipe(steps: Sequence[Mapping[str, Any]] = STEPS) -> Recipe:
    return Recipe.model_validate(
        {"steps": [{"id": f"s{i}", "on": True, **step} for i, step in enumerate(steps, 1)]}
    )


def texts(row: Row) -> Row:
    return {k: str(v) if isinstance(v, date) else v for k, v in row.items()}


def asked(
    today: date, tables: Mapping[str, Copies], links: Mapping[str, str] | None = None, **changed: Any
) -> Asked:
    """`links` is the approved name for each record. Without it, everybody by their own name."""
    clients = tables[CLIENTS][-1][1]
    if links is None:
        links = {row["name"]: row["id"] for row in clients if row.get("name") and row.get("id")}
    given = {
        "today": today,
        "map": data_map(),
        "recipe": recipe(),
        "tables": {
            table: held(
                table,
                SHAPES[table][0],
                SHAPES[table][1],
                [(taken, frame_of([texts(row) for row in rows], SHAPES[table][1])) for taken, rows in copies],
            )
            for table, copies in tables.items()
        },
        "names": {
            CALLS: [Link.model_validate({"name": n, "record": r}) for n, r in links.items()],
        },
    }
    return Asked(**{**given, **changed})


def alone(
    record: Row,
    related: Mapping[str, Sequence[Row]],
    says: Mapping[str, tuple[date, date]] = MappingProxyType({}),
    **more: Any,
) -> OneRecord:
    """As somebody sends it: days are text, and blanks may be left out."""

    def sent(row: Row) -> Row:
        return {k: v for k, v in texts(row).items() if v is not None}

    return OneRecord.model_validate(
        {
            "record_id": record["id"],
            "record": sent(record),
            "related": [
                {
                    "table": t,
                    "rows": [sent(row) for row in rows],
                    **(dict(zip(("first", "until"), says[t], strict=True)) if t in says else {}),
                }
                for t, rows in related.items()
            ],
            **more,
        }
    )


def of_run(kept: Sequence[Own], record: str, says: Mapping[str, tuple[date, date]]) -> OneRecord:
    """The rows of one record, out of what a run wrote down."""

    def rows(own: Own) -> list[Row]:
        mine = own.rows.filter(pl.col(RECORD) == record).iter_rows(named=True)
        return [{name: row[f"c{i}"] for i, name in enumerate(own.columns)} for row in mine]

    main, *others = kept
    told = main.rows.row(by_predicate=pl.col(RECORD) == record, named=True)
    one = alone(
        {"id": record},
        {own.table: rows(own) for own in others},
        says,
        stored=True,
        unmatched=[own.table for i, own in enumerate(others) if told[f"told_{i}"] is False],
    )
    own = {k: v for k, v in texts(rows(main)[0]).items() if v is not None}
    return OneRecord.model_validate({**one.model_dump(exclude_unset=True), "record": own})


def shapes(ready: Ready) -> list[Any]:
    """The tables without their copies, as a model keeps them."""
    return [
        SimpleNamespace(
            table=t.id,
            name=t.name,
            columns=[SimpleNamespace(name=c, type=kind) for c, kind in t.types.items()],
        )
        for t in ready.asked.tables.values()
    ]
