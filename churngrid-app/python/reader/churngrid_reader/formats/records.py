"""JSON: one record on each line, or a list of records."""

import json
import re
from collections.abc import Callable, Iterator
from typing import Any, BinaryIO

from churngrid_reader.refusal import RefusedError
from churngrid_reader.table import Give, Notes, from_records

from .text import Encoding, open_text

LOOKS_LIKE = re.compile(r"\s*(\[\s*(\{\s*[\"}]|\]|$)|\{\s*([\"}]|$))")
LARGEST = 16 * 1024 * 1024
CHUNK = 256 * 1024
SPACE = re.compile(r"[ \t\r\n]*")

_decoder = json.JSONDecoder(parse_constant=lambda _: None)


def _bad(where: str) -> RefusedError:
    return RefusedError(f"{where} is not a valid record", "Use one JSON record on each line, or a list of records.")


def _record(value: Any, where: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _bad(where)
    return value


def lines(stream: Iterator[str]) -> Iterator[dict[str, Any]]:
    for number, line in enumerate(stream, 1):
        if line.isspace():
            continue
        try:
            value = _decoder.decode(line)
        # Too deep, or a number with thousands of digits
        except (ValueError, RecursionError):
            raise _bad(f"Line {number:,}") from None
        yield _record(value, f"Line {number:,}")


def listed(read: Callable[[int], str]) -> Iterator[dict[str, Any]]:
    held = read(CHUNK)
    at = held.index("[") + 1
    number = 1

    def next_mark() -> str:
        nonlocal held, at
        while True:
            at = SPACE.match(held, at).end()  # type: ignore[union-attr]
            if at < len(held):
                return held[at]
            held, at = read(CHUNK), 0
            if not held:
                raise RefusedError("The list of records is never closed", "The file ends too soon. Export it again.")

    if next_mark() == "]":
        return
    while True:
        next_mark()
        while True:
            try:
                value, at = _decoder.raw_decode(held, at)
                break
            except RecursionError:
                raise _bad(f"Record {number:,}") from None
            except ValueError:
                # It may only be that the rest of the record has not been read yet. Twice as much each time
                more = read(max(CHUNK, len(held) - at)) if len(held) - at < LARGEST else ""
                if not more:
                    raise _bad(f"Record {number:,}") from None
                held, at = held[at:] + more, 0
        yield _record(value, f"Record {number:,}")
        number += 1
        mark = next_mark()
        at += 1
        if mark == "]":
            return
        if mark != ",":
            raise _bad(f"Record {number:,}")


def read(file: BinaryIO, encoding: Encoding, give: Give, position: Callable[[], int]) -> Notes:
    is_list = open_text(file, encoding).read(4096).lstrip().startswith("[")
    stream = open_text(file, encoding)
    return from_records(listed(stream.read) if is_list else lines(stream), give, position)
