"""Files in somebody's own bucket, at Amazon S3 or a service that speaks like it.

Each file right under the folder is a table. So is each folder in it, with everything it holds put one below another.
A file is opened by the same program as one that somebody uploads, which is shut in.
"""

import base64
import hashlib
import hmac
import http.client
import io
import os
import re
import socket
import tempfile
import time
import xml.etree.ElementTree as ET
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import IO, Any
from urllib.parse import quote, unquote_plus

import pyarrow as pa
from churngrid_contract.models import ColumnPlan, DatabasePass, TableCompareRequest, TableCopyRequest
from churngrid_service.sealed import HEADER, MAGIC, encrypt

from .comparing import Comparing
from .connector import LOOKING, TABLES
from .copying import LARGEST_TABLE, Copy, read_part, source_name, too_large
from .parse import LARGEST
from .profile import Profile
from .reading import Whole, read
from .refusal import RefusedError
from .table import printable
from .way_out import Incoming, NoConnectionError, over_tls, through_guard

FILES = 10_000
# Of one table. A program is started for each
TOGETHER = 1_000
# Of one answer that is not a file
LARGEST_LIST = 16 * 1024 * 1024
# A first look takes the newest file of a table, and one of an ordinary size if there is one
ORDINARY = 200 * 1024 * 1024
# Files without rows that a first look passes over before it gives up
EMPTY = 10
KINDS = (".csv", ".tsv", ".txt", ".json", ".jsonl", ".ndjson", ".parquet", ".xlsx")
# Often without the names of blank values, so that no one file says which columns there are
JSON = (".json", ".jsonl", ".ndjson")
# These hold rows too, and a table without them would seem to be whole
CLOSED = (".gz", ".tgz", ".bz2", ".zst", ".xz", ".lz4", ".snappy", ".zip", ".7z", ".rar", ".tar")
CLOSED += (".xls", ".xlsb", ".xlsm", ".ods", ".orc", ".avro")
PROBLEMS = {
    **dict.fromkeys(("InvalidAccessKeyId", "SignatureDoesNotMatch", "InvalidToken", "Unauthorized"), "sign-in-refused"),
    **dict.fromkeys(("NoSuchBucket", "InvalidBucketName"), "no-such-database"),
    **dict.fromkeys(("PermanentRedirect", "AuthorizationHeaderMalformed"), "wrong-region"),
    **dict.fromkeys(("IllegalLocationConstraintException", "InvalidRegionName"), "wrong-region"),
    "AccessDenied": "may-not-read",
    "SlowDown": "too-many-connections",
}
# What may be so of one file and not of the others
ONE_FILE = {
    "AccessDenied": (
        "ChurnGrid may not open this file",
        "Let the role or key read every file in the folder. If the files are encrypted with a key of your own in "
        "Amazon KMS, let it use that key to decrypt them.",
    ),
    "InvalidObjectState": (
        "This file is in an archive",
        "Amazon keeps it where it cannot be read at once. Restore it, or move it out of the folder.",
    ),
}


@dataclass(frozen=True)
class File:
    key: str
    size: int
    tag: str
    # As the service writes it, which is always in the same way
    changed: str


def signature(given: DatabasePass, path: str, query: str, headers: dict[str, str]) -> str:
    """The `authorization` of a GET, as Amazon describes it ("AWS Signature Version 4")."""
    assert given.bucket  # noqa: S101
    at = headers["x-amz-date"]
    names = ";".join(sorted(headers))
    lines = [f"{name}:{headers[name]}" for name in sorted(headers)]
    asked = "\n".join(["GET", path, query, *lines, "", names, headers["x-amz-content-sha256"]])
    scope = f"{at[:8]}/{given.bucket.region}/s3/aws4_request"
    text = "\n".join(["AWS4-HMAC-SHA256", at, scope, hashlib.sha256(asked.encode()).hexdigest()])
    key = f"AWS4{given.password}".encode()
    for part in scope.split("/"):
        key = hmac.digest(key, part.encode(), "sha256")
    sign = hmac.digest(key, text.encode(), "sha256").hex()
    return f"AWS4-HMAC-SHA256 Credential={given.user}/{scope},SignedHeaders={names},Signature={sign}"


class _Line:
    """What the standard library asks of a socket."""

    def __init__(self, line: socket.socket, seconds: float) -> None:
        self.sendall = line.sendall
        self._in = io.BufferedReader(Incoming(line, seconds), 64 * 1024)

    def makefile(self, _: str) -> io.BufferedReader:
        return self._in

    def close(self) -> None:
        """The answer is still being read when this is called. `Bucket` hangs up."""


@contextmanager
def _broken_off() -> Iterator[None]:
    """Around what the service says, and nothing else. A full disk is trouble of our own."""
    try:
        yield
    except (http.client.HTTPException, OSError, ValueError):
        raise NoConnectionError("broken-off") from None


def _some(answer: http.client.HTTPResponse, most: int) -> bytes:
    with _broken_off():
        return answer.read(most)


class Bucket:
    def __init__(self, given: DatabasePass, seconds: float) -> None:
        if not given.bucket:
            raise ValueError("Not a bucket")
        self._given = given
        self._folder = given.bucket.folder
        self._ends = time.monotonic() + seconds

    @contextmanager
    def _ask(self, path: str, query: dict[str, str], **more: str) -> Iterator[http.client.HTTPResponse]:
        given, one = self._given, path
        host = given.host if given.port == 443 else f"{given.host}:{given.port}"
        path = quote(f"/{given.database}{path}", safe="/")
        words = "&".join(f"{quote(name, safe='')}={quote(query[name], safe='')}" for name in sorted(query))
        headers = {
            "host": host,
            "x-amz-content-sha256": hashlib.sha256().hexdigest(),
            "x-amz-date": datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ"),
        }
        if given.bucket and given.bucket.session:
            headers["x-amz-security-token"] = given.bucket.session
        headers["authorization"] = signature(given, path, words, headers)
        left = self._ends - time.monotonic()
        if left <= 0:
            raise NoConnectionError("no-answer")
        line = over_tls(through_guard(given), given)
        try:
            asked = http.client.HTTPConnection(given.host)
            asked.sock = _Line(line, left)  # type: ignore[assignment]
            with _broken_off():
                asked.request("GET", f"{path}?{words}" if words else path, headers={**headers, **more})
                answer = asked.getresponse()
            if answer.status != 200:
                found = re.search(rb"<Code>(\w{1,60})</Code>", _some(answer, 10_000))
                code = found.group(1).decode() if found else ""
                if one and code in ONE_FILE:
                    raise RefusedError(*ONE_FILE[code])
                busy = "too-many-connections" if answer.status in (429, 500, 503) else "broken-off"
                raise NoConnectionError(PROBLEMS.get(code, busy))
            yield answer
        finally:
            line.close()

    def _files(self) -> Iterator[File]:
        after: str | None = None
        # A service that has no end is left alone
        for _ in range(1 + 2 * FILES // 1000):
            query = {"list-type": "2", "prefix": self._folder, "encoding-type": "url"}
            with self._ask("", {**query, "continuation-token": after} if after else query) as answer:
                body = _some(answer, LARGEST_LIST + 1)
            try:
                # As text first, so that nothing can hide behind another way of writing letters
                said = body.decode()
                if len(body) > LARGEST_LIST or "<!" in said:
                    raise NoConnectionError("broken-off")
                page = ET.fromstring(said)  # noqa: S314
                coded = page.findtext("{*}EncodingType") == "url"
                for one in page.iterfind("{*}Contents"):
                    text = {
                        name: one.findtext(f"{{*}}{name}") or "" for name in ("Key", "Size", "ETag", "LastModified")
                    }
                    key, size = unquote_plus(text["Key"]) if coded else text["Key"], int(text["Size"])
                    # As long and as large as Amazon lets them be, with room to spare
                    if len(key) > 1024 or not 0 <= size < 2**53:
                        raise NoConnectionError("broken-off")
                    yield File(key, size, text["ETag"], text["LastModified"][:40])
            except (ET.ParseError, ValueError):
                raise NoConnectionError("broken-off") from None
            after = page.findtext("{*}NextContinuationToken")
            if page.findtext("{*}IsTruncated") != "true":
                return
            if not after:
                raise NoConnectionError("broken-off")
        raise NoConnectionError("too-many-files")

    def tables(self) -> tuple[dict[str, list[File]], dict[str, RefusedError], list[str]]:
        """The files of each table, the newest first. Then the tables that cannot be read, and files of other kinds."""
        out: dict[str, list[File]] = {}
        called: dict[str, tuple[str, bool]] = {}
        refused: dict[str, RefusedError] = {}
        others: list[str] = []
        count = 0
        for file in self._files():
            *folders, last = file.key.removeprefix(self._folder).split("/")
            kind = last.lower()
            # Folders that are kept as files, and what programs leave for themselves, such as `_SUCCESS`
            if not file.key.startswith(self._folder) or not file.size or any(p[:1] in ("", ".", "_") for p in folders):
                continue
            if last[:1] in ("", ".") or (last[0] == "_" and not kind.endswith(KINDS)):
                continue
            count += 1
            if count > FILES:
                raise NoConnectionError("too-many-files")
            first = [*folders, last][0]
            name = printable(first) or "A name that cannot be shown"
            # Programs that split up a table often give the pieces no ending, or a number for one
            if folders and (kind.endswith(CLOSED) or kind.rpartition(".")[2].isdigit() or "." not in kind):
                refused[name] = RefusedError(
                    f"“{printable(last)[-60:]}” is of a kind that ChurnGrid does not read",
                    f"It is in “{name[:60]}”, and the table would not be whole without it. Unpack it or save it as "
                    "CSV or Parquet, or move it to another folder.",
                )
            elif not kind.endswith(KINDS):
                others.append(printable(last))
            elif called.setdefault(name, (first, bool(folders))) != (first, bool(folders)):
                refused[name] = RefusedError(
                    f"Two folders or files look as if both were called “{name[:60]}”",
                    "ChurnGrid cannot tell them apart. Rename one of them.",
                )
            else:
                out.setdefault(name, []).append(file)
        for name, files in out.items():
            files.sort(key=lambda f: (f.changed, f.key), reverse=True)
            if len(files) > TOGETHER:
                refused[name] = RefusedError(
                    f"There are more than {TOGETHER:,} files in “{name[:60]}”",
                    "Put the older ones together in larger files, or in another folder.",
                )
        return {name: out[name] for name in sorted(out) if name not in refused}, refused, others

    def rows(self, file: File, notes: dict[str, Any], whole: Whole | None = None) -> Iterator[pa.RecordBatch]:
        """One file, and of a workbook the first sheet. `notes` gets what was found."""
        try:
            with self._sealed(file) as (sealed, key):
                about: dict[str, Any] = {}
                for found, batch in read(sealed, key, file.size, {"first": True}, whole=whole):
                    about = found.notes
                    yield batch
                notes.update(about)
        except RefusedError as error:
            name = printable(file.key.removeprefix(self._folder)[-100:])
            raise RefusedError(error.title, f"This is about “{name}”. {error.text}"[:400], error.empty) from None

    @contextmanager
    def _sealed(self, file: File) -> Iterator[tuple[IO[bytes], str]]:
        """One file on the scratch disk, encrypted with a key that is made for it and never written down."""
        if file.size > LARGEST:
            raise RefusedError("This file is too large", "The limit is 5 GB for one file. Split it into smaller ones.")
        key = os.urandom(32)
        # Only the file that was in the list. One that was replaced a moment later is for the next time
        with self._ask(f"/{file.key}", {}, **{"if-match": file.tag}) as answer, tempfile.TemporaryFile() as out:
            size = 0

            def pieces() -> Iterator[bytes]:
                nonlocal size
                while size <= file.size and (piece := _some(answer, 1024 * 1024)):
                    size += len(piece)
                    yield piece

            for piece in encrypt(pieces(), key, MAGIC + bytes(HEADER - len(MAGIC))):
                out.write(piece)
            if size != file.size:
                raise NoConnectionError("broken-off")
            out.flush()
            yield out, base64.b64encode(key).decode()


def look(given: DatabasePass, report: Any) -> dict[str, Any]:
    """Every table in the folder, with what its newest file holds."""
    bucket = Bucket(given, 1800)
    every, refused, others = bucket.tables()
    started = time.monotonic()
    found: list[dict[str, Any]] = []
    left_out = [{"name": name, "why": f"{error.title}."[:200]} for name, error in sorted(refused.items())]
    if others:
        more = f"It and {len(others) - 1:,} more are of kinds" if others[1:] else "It is of a kind"
        left_out.append({"name": others[0], "why": f"{more} that ChurnGrid does not read."})
    failed = "nothing-readable"
    unread = 0
    for done, (name, files) in enumerate(every.items()):
        if len(found) >= TABLES or time.monotonic() - started > LOOKING:
            why = f"There are {len(every) - done:,} more tables than ChurnGrid looks at in one go."
            left_out.append({"name": name, "why": why})
            break
        try:
            file, profile, notes, more_sheets = _first(bucket, files)
        except RefusedError as error:
            left_out.append({"name": name, "why": f"{error.title}."[:200]})
            if error.title == ONE_FILE["AccessDenied"][0]:
                failed = "may-not-read"
            continue
        if more_sheets:
            called = printable(file.key.rsplit("/", 1)[-1])[:150]
            why = "Only the first sheet of a workbook is read."
            left_out.append({"name": f"Every sheet but the first of {called}", "why": why})
        about = {"rows": profile.rows * sum(f.size for f in files) // file.size, "about": True} if files[1:] else {}
        kept = {key: notes[key] for key in ("heading_row", "skipped", "skipped_rows", "shortened")}
        found.append({"name": name, **profile.result(), **about, **kept})
        unread += notes.get("unread", 0)
        report(100 * (done + 1) // len(every))
    if not found:
        raise NoConnectionError(failed)
    return {
        "kind": given.kind,
        "separator": None,
        "encoding": None,
        "unread": unread,
        "tables": found,
        "left_out": left_out[:200],
    }


def _first(bucket: Bucket, files: list[File]) -> tuple[File, Profile, dict[str, Any], bool]:
    """What the newest file with rows holds, or the newest of an ordinary size if there is one."""
    some = [f for f in files if f.size <= ORDINARY] or files
    for file in some[:EMPTY]:
        profile, notes, whole = Profile(), dict[str, Any](), Whole()
        try:
            for batch in bucket.rows(file, notes, whole):
                profile.add(batch)
            return file, profile, notes, bool(whole.left_out)
        except RefusedError as error:
            if not error.empty:
                raise
            nothing = error
    raise nothing


def _of(bucket: Bucket, table: str) -> list[File]:
    every, refused, _ = bucket.tables()
    if table in refused:
        raise refused[table]
    files = every.get(table)
    if not files:
        raise RefusedError(
            f"There is nothing called “{table[:60]}” any more",
            "The file or folder was removed or renamed, or ChurnGrid may not see it.",
        )
    if sum(f.size for f in files) > LARGEST_TABLE:
        raise too_large()
    return files


def _seal(files: Sequence[File], until: str) -> str:
    """Of every file up to a moment. When it is the same, none of them was changed, removed or put in between."""
    known = sorted((f.key, f.tag, f.size) for f in files if f.changed <= until)
    return hashlib.sha256(repr(known).encode()).hexdigest()


def copy(asked: TableCopyRequest, report: Any) -> dict[str, Any]:
    bucket, plan, since = Bucket(asked.database, 3000), asked.plan, asked.since
    key, last = (plan.model_dump(include={"key", "last"})[name] for name in ("key", "last"))
    files = _of(bucket, asked.table)
    # A row in a file never changes, so what is there already does for files that are still the same
    fresh = files
    if since and _seal(files, since.mark.column) == since.mark.until:
        fresh = [f for f in files if f.changed > since.mark.column]
    parts = since.parts if since and len(fresh) < len(files) else []
    with tempfile.TemporaryFile() as scratch:
        made = Copy(plan.columns, key, scratch)
        for part in map(read_part, parts):
            if part.schema.remove_metadata() != made.schema:
                raise NoConnectionError("broken-off")
            made.put(part)
        before = made.counts.rows
        known = {source_name(column) for column in plan.columns}
        added, skipped, shortened = Profile(), 0, 0
        size, done = sum(f.size for f in fresh), 0
        newest: File | None = None
        kept = [column for column in plan.columns if column.keep]
        missing: list[ColumnPlan] = []
        nothing: RefusedError | None = None
        for file in fresh:
            seen: set[str] = set()
            notes: dict[str, Any] = {}
            done += file.size
            try:
                for batch in bucket.rows(file, notes):
                    seen.update(batch.schema.names)
                    made.add(batch)
                    if not newest and (new := [name for name in batch.schema.names if name not in known]):
                        added.add(batch.select(new))
            except RefusedError as error:
                if not error.empty:
                    raise
                nothing = error
                continue
            # The newest file with rows says which columns there are now. Older ones may be from before a change
            if not newest:
                newest, missing = file, [c for c in kept if source_name(c) not in seen]
                if missing and not file.key.lower().endswith(JSON):
                    break
            if len(files) > 1 and not any(source_name(c) in seen for c in kept):
                name = printable(file.key.rsplit("/", 1)[-1])[-60:]
                raise RefusedError(
                    f"“{name}” has none of the columns of this table",
                    "It lies in the same folder, so its rows would be part of the table. Move it to another folder.",
                )
            missing = [c for c in missing if source_name(c) not in seen]
            skipped, shortened = skipped + notes["skipped"], shortened + notes["shortened"]
            report(80 * done // size)
        if nothing and not made.counts.rows:
            raise nothing
        shape = {"missing": [c.name for c in missing], "added": added.result()["columns"] if added.rows else []}
        # Files that were read before and are still the same had every column
        if missing and not (newest and newest.key.lower().endswith(JSON) and parts):
            return {"shape": shape}
        shape["missing"] = []
        asked_for = made.counts.rows - before
        written = made.finish(last, plan.parts, lambda p: report(80 + p // 5))
    copied = made.result(written, skipped, shortened)
    until = files[0].changed
    return {
        "copied": copied,
        "whole": not parts,
        "asked": asked_for,
        # What went wrong is counted again each time, so that nobody takes the last few files for all of them
        "mark": None if skipped or shortened or copied["misfits"] else {"column": until, "until": _seal(files, until)},
        **({"shape": shape} if newest else {}),
    }


def compare(asked: TableCompareRequest, report: Any) -> dict[str, Any]:
    bucket = Bucket(asked.database, 3000)
    made = Comparing(asked.plan, asked.model_dump(include={"key"})["key"], asked.last)
    now: set[str] = set()
    files = _of(bucket, asked.table)
    newest: File | None = None
    for done, file in enumerate(files):
        try:
            for batch in bucket.rows(file, {}):
                newest = newest or file
                if file is newest or (newest.key.lower().endswith(JSON) and file.key.lower().endswith(JSON)):
                    now.update(batch.schema.names)
                # A column that only older files have is gone
                if names := [name for name in batch.schema.names if name in now]:
                    made.add(batch.select(names))
        except RefusedError as error:
            if not error.empty or (file is files[-1] and not newest):
                raise
        report(100 * (done + 1) // len(files))
    return made.result()
