"""One job in a process of its own: a fresh start every time, with limits, and nothing left behind.

`python -m churngrid_service.work package.module:function` reads the input as JSON on stdin and writes events on
stdout, one JSON object on each line. Started by the server, never by a person.
"""

import importlib
import json
import os
import sys
from collections.abc import Callable
from typing import Any

from churngrid_contract.models import JobEvent

from churngrid_service.errors import CannotDoError

type Json = dict[str, Json] | list[Json] | str | int | float | bool | None
type Handler = Callable[[dict[str, Any], Callable[[int], None]], Json]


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


def main() -> None:
    # Anything that prints goes to the log and cannot break the messages
    events = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)

    def say(**event: Any) -> None:
        events.write(JobEvent.model_validate(event).to_json() + "\n")
        events.flush()

    limit(int(sys.argv[2]), int(sys.argv[3]))
    module, _, name = sys.argv[1].partition(":")
    try:
        handler: Handler = getattr(importlib.import_module(module), name)
        result = handler(json.load(sys.stdin), lambda percent: say(type="progress", percent=percent))
        say(type="done", result=result)
    except CannotDoError as error:
        say(type="failed", problem=str(error)[:500], again=False)
    except MemoryError:
        say(type="failed", problem="This needed more memory than one job may use.", again=False)
    except Exception as error:
        # The kind of error and where, but not its message, which may quote a row
        at = error.__traceback__
        while at and at.tb_next:
            at = at.tb_next
        where = f"{os.path.basename(at.tb_frame.f_code.co_filename)}:{at.tb_lineno}" if at else "?"
        print(f"{type(error).__name__} at {where}", file=sys.stderr)
        say(type="failed", problem="Something went wrong on our side and the work stopped.", again=True)


if __name__ == "__main__":
    main()
