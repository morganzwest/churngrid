"""What the app can ask the reader to do. Each runs in a process of its own (`churngrid_service.work`)."""

import tempfile
from collections.abc import Callable
from typing import Any

from churngrid_contract.models import CopyRequest, CopyResult, FileChoices, FilePass, LookRequest, LookResult
from churngrid_service.errors import CannotDoError
from churngrid_service.files import fetch_sealed

from .copying import Copy
from .parse import LARGEST
from .profile import Profile
from .reading import Whole, read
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
    return CopyResult.model_validate(found).model_dump(exclude_unset=True)


def _copy(asked: CopyRequest, report: Report) -> dict[str, Any]:
    given, plan = asked.file, asked.plan
    choices = asked.choices.model_dump(exclude_unset=True)
    # Plain values. Some of them are wrapped in classes of their own
    key, last = (plan.model_dump(include={"key", "last"})[name] for name in ("key", "last"))
    if (table := asked.model_dump(include={"table"})["table"]) is not None:
        choices["table"] = table
    known = {column.name for column in plan.columns}
    kept = {column.name for column in plan.columns if column.keep}
    seen: set[str] = set()
    found = Profile()
    notes: dict[str, Any] = {}
    with fetch_sealed(given, LARGEST) as file, tempfile.TemporaryFile() as scratch:
        made = Copy(plan.columns, key, scratch)
        # Reading is most of the work, and writing the parts is the rest
        for part, batch in read(file, given.key, given.size or 0, choices, lambda p: report(p * 8 // 10)):
            notes = part.notes
            seen.update(batch.schema.names)
            made.add(batch)
            found.add(batch)
        columns = found.result()["columns"]
        shape = {
            "missing": [column.name for column in plan.columns if column.keep and column.name not in seen],
            "added": [column for column in columns if column["name"] not in known],
        }
        if shape["missing"]:
            return {"shape": shape}
        parts = made.finish(last, plan.parts, lambda p: report(80 + p // 5))
    counts = made.counts
    return {
        "copied": {
            "rows": counts.rows,
            "columns": [
                {key: column[key] for key in ("name", "blank", "distinct", "more")}
                for column in columns
                if column["name"] in kept
            ],
            "no_key": counts.no_key,
            "skipped": notes["skipped"],
            "shortened": notes["shortened"],
            "misfits": [{"column": name, "count": count} for name, count in counts.misfits.items()],
            "parts": parts,
        },
        **({"shape": shape} if shape["added"] else {}),
    }


def run(body: dict[str, Any], report: Report) -> dict[str, Any]:
    match body.get("do"):
        case "look":
            return look(body, report)
        case "copy":
            return copy(body, report)
        case _:
            raise CannotDoError("The reader does not know how to do this.")
