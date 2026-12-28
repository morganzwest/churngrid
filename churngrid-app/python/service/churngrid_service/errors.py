"""Apart from `work`, which runs as the main program. An error defined there would exist twice and never match."""


class CannotDoError(Exception):
    """Trying again will not fix it. The message is for the person who asked, and never quotes a row."""

    altered = False


class AlteredError(CannotDoError):
    """A file is not the one that was made, so it was not used. The app raises an alert (FR-79)."""

    altered = True


def told(error: CannotDoError) -> dict[str, str | bool]:
    """The last event of a job, or the answer to a question."""
    return {"type": "failed", "problem": str(error)[:500], "again": False} | (
        {"altered": True} if error.altered else {}
    )
