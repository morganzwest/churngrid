"""Opens a file by handing it to a program that is shut in, and believes nothing it sends back without checking."""

import json
import os
import struct
import subprocess
import sys
import threading
from array import array
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from typing import IO, Any

import pyarrow as pa

from .refusal import RefusedError
from .table import COLUMNS, NUMBERS

MEMORY = 2 * 1024**3
SECONDS = 1800
# To load the program, on a very busy machine
START = 120
LARGEST_FRAME = 512 * 1024 * 1024
KEEP = ("PATH", "PYTHONPATH", "VIRTUAL_ENV", "LANG", "SYSTEMROOT", "SYSTEMDRIVE")


def too_much() -> RefusedError:
    return RefusedError(
        "This file needs too much memory or time to open",
        "Save it as CSV, or split it into smaller files, and add it again.",
    )


class ReaderFaultError(Exception):
    """Our own fault, not the file's."""


@dataclass
class Found:
    """A table as it was read. `notes` is only there once its last batch has been taken."""

    name: str | None
    notes: dict[str, Any] = field(default_factory=dict)
    # Which rows of the file its last batch holds, if they have numbers there
    numbers: Sequence[int] | None = None


@dataclass
class Whole:
    """What is true of the whole file."""

    kind: str = ""
    # Whether the system really shut the program in. False only on a developer's Windows or Mac
    shut_in: bool = False
    # Sheets that hold no table, and why
    left_out: list[tuple[str, str]] = field(default_factory=list)


def _frames(pipe: IO[bytes]) -> Iterator[tuple[bytes, bytes]]:
    while start := pipe.read(5):
        if len(start) < 5:
            return
        kind, length = struct.unpack(">cI", start)
        if length > LARGEST_FRAME:
            raise ReaderFaultError("A frame was too large")
        contents = pipe.read(length)
        if len(contents) < length:
            return
        yield kind, contents


def _stop_after(seconds: int, child: subprocess.Popen[bytes]) -> threading.Timer:
    clock = threading.Timer(seconds, child.kill)
    clock.start()
    return clock


def _message(contents: bytes) -> object:
    try:
        return json.loads(contents)
    except ValueError:
        raise ReaderFaultError("A message was not valid") from None


def _batch(contents: bytes) -> tuple[pa.RecordBatch, Sequence[int] | None]:
    try:
        with pa.ipc.open_stream(contents) as stream:
            batch = stream.read_next_batch()
        batch.validate(full=True)
    except (pa.ArrowException, OSError, StopIteration):
        raise ReaderFaultError("A batch was not valid") from None
    if batch.num_columns > COLUMNS or any(column.type != pa.string() for column in batch.schema):
        raise ReaderFaultError("A batch had the wrong shape")
    said = (batch.schema.metadata or {}).get(NUMBERS)
    if said is None:
        return batch, None
    if len(said) != 8 * batch.num_rows:
        raise ReaderFaultError("The rows of a batch had no numbers")
    return batch.replace_schema_metadata(None), array("q", said)


def read(
    file: IO[bytes],
    key: str,
    size: int,
    choices: dict[str, Any] | None = None,
    progress: Callable[[int], None] = lambda _: None,
    whole: Whole | None = None,
    memory: int = MEMORY,
    seconds: int = SECONDS,
) -> Iterator[tuple[Found, pa.RecordBatch]]:
    """`file` is still encrypted. Gives each table in turn, a batch at a time. Later batches may have more columns.

    Raises RefusedError with words for the person, and may do so after giving some batches.
    """
    whole = whole if whole is not None else Whole()
    started = False
    file.seek(0)
    env = {name: os.environ[name] for name in KEEP if name in os.environ}
    child = subprocess.Popen(  # noqa: S603
        [
            sys.executable,
            "-m",
            "churngrid_reader.parse",
            str(size),
            str(memory),
            str(seconds),
            json.dumps(choices or {}),
        ],
        stdin=file,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env={
            **env,
            "CHURNGRID_FILE_KEY": key,
            # One thread, and memory taken only as it is needed
            "ARROW_DEFAULT_MEMORY_POOL": "system",
            "OMP_NUM_THREADS": "1",
            "MALLOC_ARENA_MAX": "1",
        },
    )
    clock = _stop_after(START, child)
    assert child.stdout  # noqa: S101
    now: Found | None = None
    try:
        for kind, contents in _frames(child.stdout):
            if kind == b"B":
                if now is None:
                    raise ReaderFaultError("A batch came before its table")
                batch, now.numbers = _batch(contents)
                yield now, batch
                continue
            match _message(contents):
                case {"percent": int(percent)}:
                    progress(percent)
                case {"shut_in": bool(done)}:
                    if not done and sys.platform == "linux":
                        raise ReaderFaultError("The program was not shut in")
                    whole.shut_in, started = done, True
                    clock.cancel()
                    clock = _stop_after(seconds, child)
                case {"kind": str(what)}:
                    whole.kind = what
                case {"table": None | str() as name}:
                    now = Found(name)
                case {"end": dict(notes)} if now:
                    now.notes.update(notes)
                case {"sheet": str(name), "problem": str(problem)}:
                    whole.left_out.append((name, problem))
                case {"refused": [str(title), str(text)], "empty": bool(empty)}:
                    raise RefusedError(title, text, empty)
                case {"too_much": True}:
                    raise too_much()
                case {"finished": True}:
                    return
                case {"broken": str(where)}:
                    raise ReaderFaultError(where)
                case _:
                    raise ReaderFaultError("A frame was not understood")
        if not started:
            raise ReaderFaultError("The program did not start")
        # It was stopped for memory or time, or a file made it fall over. Either way this file cannot be read
        raise too_much()
    finally:
        clock.cancel()
        child.kill()
        child.stdout.close()
        child.wait()
