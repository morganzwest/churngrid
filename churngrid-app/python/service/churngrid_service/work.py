"""One job in a process of its own: a new one every time, with limits, and nothing left behind.

`python -m churngrid_service.work package.module:function` reads the input as JSON on stdin and writes events on
stdout, one JSON object on each line. Started by the server, never by a person.
"""

import importlib
import json
import os
import sys
from collections.abc import Callable
from typing import Any, Protocol

from churngrid_contract.models import JobEvent

from churngrid_service.errors import AlteredError, CannotDoError, told
from churngrid_service.sealed import DamagedFileError

type Json = dict[str, Json] | list[Json] | str | int | float | bool | None


class Report(Protocol):
    def __call__(self, percent: int, doing: str | None = None) -> None: ...


type Handler = Callable[[dict[str, Any], Report], Json]


def limit(memory: int, seconds: int) -> None:
    """The kernel stops a job that goes past these. Windows has no such limits, so there only the clock is kept."""
    try:
        import resource
    except ImportError:
        return
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    resource.setrlimit(resource.RLIMIT_CPU, (seconds, seconds + 5))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))


def where(error: BaseException | None) -> str:
    """The kind of error and where, for the log, but not its message, which may quote a row or a password."""
    at = error.__traceback__ if error else None
    while at and at.tb_next:
        at = at.tb_next
    place = f"{os.path.basename(at.tb_frame.f_code.co_filename)}:{at.tb_lineno}" if at else "?"
    return f"{type(error).__name__} at {place}"


def main() -> None:
    # What goes wrong while Python tidies up is printed by Python itself, with its message
    sys.unraisablehook = lambda what: print(where(what.exc_value), file=sys.stderr)
    # Anything that prints goes to the log and cannot break the messages
    events = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)

    def say(**event: Any) -> None:
        events.write(JobEvent.model_validate(event).to_json() + "\n")
        events.flush()

    def progress(percent: int, doing: str | None = None) -> None:
        say(type="progress", percent=percent, **({"doing": doing} if doing else {}))

    limit(int(sys.argv[2]), int(sys.argv[3]))
    module, _, name = sys.argv[1].partition(":")
    try:
        handler: Handler = getattr(importlib.import_module(module), name)
        # It may have waited here since before there was a job, with everything loaded
        body = sys.stdin.buffer.read()
        if not body:
            return
        result = handler(json.loads(body), progress)
        say(type="done", result=result)
    except CannotDoError as error:
        say(**told(error))
    except DamagedFileError:
        say(**told(AlteredError("A file is not the one that was kept, so it was not used.")))
    except MemoryError:
        say(type="failed", problem="This needed more memory than one job may use.", again=False)
    except Exception as error:
        print(where(error), file=sys.stderr)
        say(type="failed", problem="Something went wrong on our side and the work stopped.", again=True)


if __name__ == "__main__":
    main()
