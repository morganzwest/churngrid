"""Turns a file into records that are scored and not kept (FR-91): a line for each row, or what is wrong with it."""

import json
from collections.abc import Callable, Iterator, Sequence
from typing import Any

import pyarrow as pa
import pyarrow.compute as pc
from churngrid_contract.models import ColumnPlan, RecordsRequest
from churngrid_service.files import fetch_sealed, send

from .copying import HELD, source_name, typed
from .parse import LARGEST
from .reading import read
from .refusal import RefusedError
from .values import trim

# As `MOST_SENT` in the contract
MOST = 100_000
# A little less than the engine takes
MOST_BYTES = 500 * 1024 * 1024
LONGEST_ID = 200
MOST_PROBLEMS = 50
FITS = {
    "number": "Enter a number.",
    "date": "Enter a date such as 2025-03-14.",
    "yes_no": "Enter yes or no.",
}


def too_many() -> RefusedError:
    return RefusedError(
        f"This file has more than {MOST:,} rows",
        "Split it into smaller files. To score so many often, add them as a source.",
    )


def too_large() -> RefusedError:
    return RefusedError("This file is too large to score at once", "Split it into smaller files.")


def records(asked: RecordsRequest, report: Callable[[int], None]) -> dict[str, Any]:
    given, choices = asked.file, asked.choices.model_dump(exclude_unset=True)
    # Plain values. Some of them are wrapped in classes of their own
    plain = asked.model_dump(include={"table", "key", "unmatched"})
    table, key, unmatched = (plain[name] for name in ("table", "key", "unmatched"))
    if table is not None:
        choices["table"] = table
    notes: dict[str, Any] = {}
    held: list[tuple[pa.RecordBatch, Sequence[int]]] = []
    rows = size = 0
    with fetch_sealed(given, LARGEST) as file:
        for part, batch in read(file, given.key, given.size or 0, choices, lambda p: report(p * 8 // 10)):
            notes = part.notes
            at = [batch.schema.get_field_index(source_name(plan)) for plan in asked.columns]
            # Those of a file where each row names its own values are simply counted
            numbers = part.numbers or range(rows + 1, rows + 1 + batch.num_rows)
            own = batch.select([i for i in at if i >= 0])
            held.append((own, numbers))
            rows += batch.num_rows
            size += own.nbytes
            if rows > MOST:
                raise too_many()
            if size > HELD:
                raise too_large()

    def lines() -> Iterator[bytes]:
        written = 0
        for batch, numbers in held:
            for line in _lines(batch, asked.columns, key, unmatched, numbers):
                made = json.dumps(line, ensure_ascii=False).encode() + b"\n"
                written += len(made)
                if written > MOST_BYTES:
                    raise too_large()
                yield made

    send(asked.records, lines())
    return {"rows": rows, "skipped": notes["skipped"], "skipped_rows": notes["skipped_rows"]}


def _lines(
    batch: pa.RecordBatch, plans: list[ColumnPlan], key: str, unmatched: list[str], numbers: Sequence[int]
) -> Iterator[dict[str, Any]]:
    names: list[str] = []
    columns: list[list[Any]] = []
    wrong: dict[int, list[dict[str, str]]] = {}
    for plan in plans:
        at = batch.schema.get_field_index(source_name(plan))
        if at < 0:
            continue
        text = batch.column(at)
        made = trim(text) if plan.name == key else typed(text, plan)
        if made.null_count > text.null_count:
            lost = pc.and_(text.is_valid(), made.is_null())
            for row in pc.indices_nonzero(lost).to_pylist():
                wrong.setdefault(row, []).append({"field": plan.name, "message": FITS[plan.type]})
        names.append(plan.name)
        columns.append(made.cast(pa.string()).to_pylist() if plan.type == "date" else made.to_pylist())
    for i, values in enumerate(zip(*columns, strict=True)):
        record = {name: value for name, value in zip(names, values, strict=True) if value is not None}
        own = record.get(key)
        problems = wrong.get(i, [])
        if not own:
            problems.insert(0, {"field": key, "message": "Every row needs an ID."})
        elif len(own) > LONGEST_ID:
            problems.insert(0, {"field": key, "message": f"An ID has at most {LONGEST_ID} characters."})
        line: dict[str, Any] = {"row": numbers[i], "id": own[:LONGEST_ID] if own else None}
        if problems:
            line["problems"] = problems[:MOST_PROBLEMS]
        else:
            line["one"] = {"record_id": own, "record": record, "related": [], "unmatched": unmatched}
        yield line
