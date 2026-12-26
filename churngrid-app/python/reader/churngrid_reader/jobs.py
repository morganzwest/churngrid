"""What the app can ask the reader to do. Each runs in a process of its own (`churngrid_service.work`)."""

from collections.abc import Callable
from typing import Any

from churngrid_contract.models import FileChoices, FilePass, LookRequest, LookResult
from churngrid_service.errors import CannotDoError
from churngrid_service.files import fetch_sealed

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


def run(body: dict[str, Any], report: Report) -> dict[str, Any]:
    match body.get("do"):
        case "look":
            return look(body, report)
        case _:
            raise CannotDoError("The reader does not know how to do this.")
