"""What the app can ask the reader to do. Each runs in a process of its own (`churngrid_service.work`)."""

import tempfile
from collections.abc import Callable
from typing import Any

from churngrid_contract.models import (
    AlikeRequest,
    AlikeResult,
    CompareRequest,
    CompareResult,
    CopyRequest,
    CopyResult,
    EraseRequest,
    EraseResult,
    FileChoices,
    FilePass,
    LookRequest,
    LookResult,
    MatchRequest,
    MatchResult,
    RecordsRequest,
    RecordsResult,
    TraceRequest,
    TraceResult,
)
from churngrid_service.errors import CannotDoError
from churngrid_service.files import fetch_sealed

from .comparing import Comparing
from .copying import Copy, source_name
from .database import compare_table, connect, copy_table
from .erasing import alike, erase, trace
from .matching import match
from .parse import LARGEST
from .profile import Profile
from .reading import Whole, read
from .records import records
from .refusal import RefusedError

type Report = Callable[[int], None]


def look(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Reads a whole file once and says what is in it, for the preview."""
    asked = LookRequest.model_validate(body)
    try:
        found = _look(asked.file, asked.choices, report)
    except RefusedError as error:
        return LookResult.model_validate({"refused": {"title": error.title, "text": error.text}}).model_dump(
            exclude_unset=True
        )
    return LookResult.model_validate({"found": found}).model_dump(exclude_unset=True)


def _look(given: FilePass, choices: FileChoices, report: Report) -> dict[str, Any]:
    whole = Whole()
    profiles: list[tuple[str | None, Profile, dict[str, Any]]] = []
    with fetch_sealed(given, LARGEST) as file:
        for table, batch in read(
            file, given.key, given.size or 0, choices.model_dump(exclude_unset=True), report, whole
        ):
            if not profiles or profiles[-1][2] is not table.notes:
                profiles.append((table.name, Profile(), table.notes))
            profiles[-1][1].add(batch)
    # Only a text file has these, and it has one table
    about = profiles[-1][2]
    return {
        "kind": whole.kind,
        "separator": about.get("separator"),
        "encoding": about.get("encoding"),
        "unread": about.get("unread", 0),
        "tables": [
            {
                "name": name,
                **profile.result(),
                **{key: notes[key] for key in ("heading_row", "skipped", "skipped_rows", "shortened")},
            }
            for name, profile, notes in profiles
        ],
        "left_out": [{"name": name, "why": why} for name, why in whole.left_out],
    }


def copy(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Copies one table into parts. Nothing is written when a column that is wanted has gone."""
    asked = CopyRequest.model_validate(body)
    try:
        found = _copy(asked, report)
    except RefusedError as error:
        found = {"refused": {"title": error.title, "text": error.text}}
    return CopyResult.model_validate(found).model_dump(mode="json", exclude_unset=True)


def _copy(asked: CopyRequest, report: Report) -> dict[str, Any]:
    given, plan = asked.file, asked.plan
    choices = _choices(asked)
    # Plain values. Some of them are wrapped in classes of their own
    key, last = (plan.model_dump(include={"key", "last"})[name] for name in ("key", "last"))
    known = {source_name(column) for column in plan.columns}
    seen: set[str] = set()
    found = Profile()
    notes: dict[str, Any] = {}
    with fetch_sealed(given, LARGEST) as file, tempfile.TemporaryFile() as scratch:
        made = Copy(plan.columns, key, scratch, plan.blocked)
        # Reading is most of the work, and writing the parts is the rest
        for part, batch in read(file, given.key, given.size or 0, choices, lambda p: report(p * 8 // 10)):
            notes = part.notes
            seen.update(batch.schema.names)
            made.add(batch)
            # Only what nobody has seen before needs a closer look
            if added := [name for name in batch.schema.names if name not in known]:
                found.add(batch.select(added))
        shape = {
            "missing": [column.name for column in plan.columns if column.keep and source_name(column) not in seen],
            "added": found.result()["columns"] if seen - known else [],
        }
        if shape["missing"]:
            return {"shape": shape}
        parts = made.finish(last, plan.parts, lambda p: report(80 + p // 5))
    return {"copied": made.result(parts, notes["skipped"], notes["shortened"]), "shape": shape}


def _choices(asked: CopyRequest | CompareRequest) -> dict[str, Any]:
    choices = asked.choices.model_dump(exclude_unset=True)
    if (table := asked.model_dump(include={"table"})["table"]) is not None:
        choices["table"] = table
    return choices


def compare(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Lays the rows of a file beside those of the last copy, when its columns are not the same any more."""
    asked = CompareRequest.model_validate(body)
    given = asked.file
    try:
        with fetch_sealed(given, LARGEST) as file:
            made = Comparing(asked.plan, asked.model_dump(include={"key"})["key"], asked.last)
            for _, batch in read(file, given.key, given.size or 0, _choices(asked), report):
                made.add(batch)
        found = {"found": made.result()}
    except RefusedError as error:
        found = {"refused": {"title": error.title, "text": error.text}}
    return CompareResult.model_validate(found).model_dump(exclude_unset=True)


def as_records(body: dict[str, Any], report: Report) -> dict[str, Any]:
    """Turns a file into records to score. Nothing is written when it is refused."""
    try:
        found = {"found": records(RecordsRequest.model_validate(body), report)}
    except RefusedError as error:
        found = {"refused": {"title": error.title, "text": error.text}}
    return RecordsResult.model_validate(found).model_dump(exclude_unset=True)


def run(body: dict[str, Any], report: Report) -> dict[str, Any]:
    match body.get("do"):
        case "look":
            return look(body, report)
        case "copy":
            return copy(body, report)
        case "compare":
            return compare(body, report)
        case "compare-table":
            return compare_table(body, report)
        case "connect":
            return connect(body, report)
        case "copy-table":
            return copy_table(body, report)
        case "records":
            return as_records(body, report)
        case "match":
            return MatchResult.model_validate(match(MatchRequest.model_validate(body), report)).model_dump()
        case "trace":
            return TraceResult.model_validate(trace(TraceRequest.model_validate(body), report)).model_dump()
        case "alike":
            return AlikeResult.model_validate(alike(AlikeRequest.model_validate(body), report)).model_dump()
        case "erase":
            return EraseResult.model_validate(erase(EraseRequest.model_validate(body), report)).model_dump()
        case _:
            raise CannotDoError("ChurnGrid is being updated. Try again in a few minutes.")
