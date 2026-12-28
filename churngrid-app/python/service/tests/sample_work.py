"""Jobs that behave well and badly, for the server's tests."""

import json
import os
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from churngrid_service.errors import AlteredError, CannotDoError
from churngrid_service.sealed import DamagedFileError

type Report = Callable[[int], None]
LOADED = time.time()


def add(body: dict[str, Any], report: Report) -> dict[str, Any]:
    print("this must not reach the app")
    report(50)
    return {"sum": body["a"] + body["b"], "pid": os.getpid(), "loaded": LOADED}


def talkative(_: dict[str, Any], report: Any) -> None:
    report(10, "Random forest: pass 1 of 3")


def refuse(_: dict[str, Any], __: Report) -> None:
    raise CannotDoError("The table has no dates.")


def damaged(_: dict[str, Any], __: Report) -> None:
    raise DamagedFileError


def crash(_: dict[str, Any], __: Report) -> None:
    raise ValueError("row 7 of Harbour IT Support is broken")


class Loud:
    def __del__(self) -> None:
        raise ValueError("row 7 of Harbour IT Support is broken")


def untidy(_: dict[str, Any], __: Report) -> None:
    Loud()


def die(_: dict[str, Any], __: Report) -> None:
    os._exit(3)


def greedy(_: dict[str, Any], __: Report) -> int:
    held = [bytearray(64 * 1024 * 1024) for _ in range(64)]
    return len(held)


def slow(body: dict[str, Any], _: Report) -> None:
    started = Path(body["note"])
    started.write_text(str(os.getpid()))
    time.sleep(30)
    started.write_text("finished")


def environment(_: dict[str, Any], __: Report) -> list[str]:
    return json.loads(json.dumps(sorted(os.environ))) + sys.argv[1:2]


def altered(body, report):
    raise AlteredError("Not used.")
