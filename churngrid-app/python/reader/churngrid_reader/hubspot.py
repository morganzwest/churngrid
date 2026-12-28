"""Companies, deals, contacts and tickets in HubSpot, as four tables. All that is known about HubSpot is in
`docs/HUBSPOT.md`.

Every record is listed for a first copy. After that a search says which records changed. A search answers only a few
times a second, shared with every other app of the account, so it gives nothing but IDs, and is asked slowly.
"""

import http.client
import json
import re
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from datetime import datetime
from time import monotonic, sleep
from typing import Any
from urllib.parse import urlencode

import pyarrow as pa
from churngrid_contract.models import DatabasePass

from .connector import SAMPLE, Column, Connector, Give, OursError, Rows, Table
from .profile import Profile
from .refusal import RefusedError
from .table import Notes, text_of
from .way_out import LARGEST_MESSAGE, ForHttp, NoConnectionError, over_tls, through_guard

VERSION = "2026-09"
KEY = "hs_object_id"
# Each with its number at HubSpot, and the property that says when a record was last changed
RECORDS = {
    "Companies": ("0-2", "hs_lastmodifieddate"),
    "Deals": ("0-3", "hs_lastmodifieddate"),
    "Contacts": ("0-1", "lastmodifieddate"),
    "Tickets": ("0-5", "hs_lastmodifieddate"),
}
# Which other records belong to one. No property has a capital or a space in its name, so none is called this
LINKS = {"Company ID": "0-2", "Contact ID": "0-1"}
LINKED = {"0-2": (), "0-1": ("Company ID",), "0-3": tuple(LINKS), "0-5": tuple(LINKS)}
HOLDS = {"number": "number", "bool": "yes_no", "date": "date", "datetime": "date", "enumeration": "category"}
# HubSpot calls these internal
INTERNAL = ("json", "object_coordinates")
# On one page of a list, of a search, and in one question about links
PAGE, FOUND, TOGETHER = 100, 200, 1000
# Longer than this, the names of the properties do not go into an address
ADDRESS = 6000
# Seconds between two calls, and between two searches. HubSpot allows 11 calls in a second, and 5 searches for all apps
GAP, SEARCH_GAP = 0.15, 0.5
# How long to wait when HubSpot asks for it or is not well, each time a little longer. It counts over ten seconds
WAITS = (1, 3, 10, 10)
# An access token ends after 30 minutes. The app gives one with at least this much left
LASTS = 25 * 60
# A search may know of a change later than of another that came after it
BEFORE = 3600 * 1000

type Record = tuple[str, dict[str, Any]]


class _LateError(NoConnectionError):
    """The next call would have been too late. `problem` is what it waited for."""


class HubSpot(Connector):
    def __init__(self, given: DatabasePass, seconds: float) -> None:
        self._given = given
        self._ends = monotonic() + min(seconds, LASTS)
        self._line: Any = None
        self._http: http.client.HTTPConnection | None = None
        # When the next call may be made, and the next search
        self._next = self._next_search = 0.0
        self._came = 0
        # The latest change there was when the records were counted
        self._latest: str | None = None

    # ---- One call

    def _open(self) -> http.client.HTTPConnection:
        try:
            plain = through_guard(self._given)
        except OSError as error:
            # Trouble with the guard is our own, and the work is tried again
            raise OursError from error
        self._line = over_tls(plain, self._given)
        opened = http.client.HTTPConnection(self._given.host)
        opened.sock = ForHttp(self._line, self._ends)  # type: ignore[assignment]
        return opened

    def _close(self) -> None:
        self._http = None
        if self._line:
            self._line.close()
            self._line = None

    def _once(self, method: str, path: str, body: bytes | None) -> tuple[int, bytes, str]:
        """The status, what was said, and how long to wait. No status when the line broke, as it may between calls."""
        if not (self._http and self._http.sock):
            self._close()
            self._http = self._open()
        self._http.sock.ends = self._ends
        headers = {"authorization": f"Bearer {self._given.password}", "accept": "application/json"}
        if body:
            headers["content-type"] = "application/json"
        try:
            self._http.request(method, path, body, headers)
            answer = self._http.getresponse()
            said = answer.read(LARGEST_MESSAGE + 1)
        except (http.client.HTTPException, OSError):
            self._close()
            return 0, b"", ""
        except NoConnectionError:
            # The rest of this answer would be taken for the next one
            self._close()
            raise
        if len(said) > LARGEST_MESSAGE:
            raise NoConnectionError("broken-off")
        self._came += len(said)
        return answer.status, said, answer.getheader("retry-after") or ""

    def _ask(self, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        search = path.endswith("/search")
        sent = json.dumps(body).encode() if body else None
        trouble = "no-answer"
        for wait in (*WAITS, None):
            now = monotonic()
            start = max(now, self._next, self._next_search if search else 0)
            if start >= self._ends:
                raise _LateError(trouble)
            sleep(start - now)
            self._next = start + GAP
            if search:
                self._next_search = start + SEARCH_GAP
            status, said, after = self._once(method, path, sent)
            if status in (200, 207):
                return json.loads(said)
            if status == 401:
                raise NoConnectionError("not-connected")
            if status == 403:
                raise NoConnectionError("may-not-read")
            # 423 and 477 are an account that HubSpot is moving
            if status and status not in (423, 429, 477) and status < 500:
                break
            trouble = {0: "broken-off", 429: "too-many-connections"}.get(status, "busy")
            if wait is None:
                raise NoConnectionError(trouble)
            self._next = monotonic() + max(wait, min(int(after), 60) if after.isdecimal() else 0)
        raise NoConnectionError("broken-off")

    def _problem(self, error: Exception) -> str | None:
        return None

    # ---- What HubSpot knows

    def _found(self) -> list[Table]:
        return [self._table(name, *about) for name, about in RECORDS.items()]

    def _table(self, name: str, kind: str, changed: str) -> Table:
        table = _Records(name, kind, 0, False, key_size=1, says_when=changed)
        table.columns = [Column(KEY, "", "id", in_key=1)]
        try:
            found = self._ask("GET", f"/crm/properties/{VERSION}/{kind}")["results"]
        except NoConnectionError as error:
            if error.problem != "may-not-read":
                raise
            # A sample of it is refused as well, and then it is named among those that were left out
            return table
        for one in found:
            called, holds = one["name"], one["type"]
            if one.get("hidden") or holds in INTERNAL or called == KEY or not re.fullmatch(r"\w{1,100}", called):
                continue
            # Our own answers. A model that learned from what another said before would only repeat it
            if called.startswith("churngrid_"):
                continue
            spare = bool(one.get("hubspotDefined"))
            table.columns.append(Column(called, "", HOLDS.get(holds), holds == "datetime", spare=spare))  # type: ignore[arg-type]
        table.columns += [Column(link, "", "id", refers=True) for link in LINKED[kind]]
        return table

    def is_master(self) -> bool:
        """HubSpot has no permission for reading alone that also lets the app keep properties of its own."""
        return False

    def _search(
        self, table: Table, limit: int, *filters: tuple[str, str, str], sort: tuple[str, str], after: str | None = None
    ) -> dict[str, Any]:
        """Only IDs and what is sorted by, because HubSpot takes no question of more than 3,000 characters."""
        found = [{"propertyName": name, "operator": how, "value": value} for name, how, value in filters]
        body = {
            "filterGroups": [{"filters": found}] if found else [],
            "sorts": [{"propertyName": sort[0], "direction": sort[1]}],
            "properties": [sort[0]],
            "limit": limit,
            **({"after": after} if after else {}),
        }
        return self._ask("POST", f"/crm/objects/{VERSION}/{table.quoted}/search", body)

    def _read(self, table: Table, names: Sequence[str], ids: Sequence[str]) -> Iterator[list[Record]]:
        """These records. One that was deleted meanwhile is not among them."""
        for i in range(0, len(ids), PAGE):
            inputs = [{"id": one} for one in ids[i : i + PAGE]]
            body = {"properties": list(names), "propertiesWithHistory": [], "inputs": inputs}
            yield _records(self._ask("POST", f"/crm/objects/{VERSION}/{table.quoted}/batch/read", body))

    def _listed(self, table: Table, names: Sequence[str]) -> Iterator[list[Record]]:
        """Every record, the oldest first."""
        asked = {"limit": str(PAGE), "properties": ",".join(names)}
        far = len(asked["properties"]) > ADDRESS
        if far:
            del asked["properties"]
        while True:
            said = self._ask("GET", f"/crm/objects/{VERSION}/{table.quoted}?{urlencode(asked, safe=',')}")
            page = _records(said)
            if far:
                yield from self._read(table, names, [one for one, _ in page])
            else:
                yield page
            asked["after"] = _next(said) or ""
            if not asked["after"]:
                return

    def _changed(self, table: Table, names: Sequence[str], *when: tuple[str, str, str]) -> Iterator[list[Record]]:
        """In the order of their IDs, each question from the last ID on.

        Pages would shift while records change, and HubSpot turns none after the 10,000th record.
        """
        last = "0"
        while True:
            said = self._search(table, FOUND, *when, (KEY, "GT", last), sort=(KEY, "ASCENDING"))
            ids = [one for one, _ in _records(said)]
            if ids:
                order = [int(one) for one in (last, *ids)]
                if order != sorted(set(order)):
                    raise NoConnectionError("broken-off")
                last = ids[-1]
                yield from self._read(table, names, ids)
            if not ids or not _next(said):
                return

    def _links(self, table: Table, link: str, ids: Sequence[str]) -> dict[str, str]:
        """The company or contact of each record. The one that somebody called the main one, or else the first."""
        path = f"/crm/associations/{VERSION}/{table.quoted}/{LINKS[link]}/batch/read"
        said = self._ask("POST", path, {"inputs": [{"id": one} for one in ids]})
        out = {}
        for one in said["results"]:
            places = [
                (all(kind.get("label") != "Primary" for kind in to["associationTypes"]), int(to["toObjectId"]))
                for to in one["to"]
            ]
            if places:
                out[str(one["from"]["id"])] = str(min(places)[1])
        return out

    # ---- What the rest of the reader asks for

    def _give(self, table: Table, columns: Sequence[Column], pages: Iterable[list[Record]], rows: Rows) -> None:
        wanted = [column.name for column in columns if column.name in LINKS]
        held: list[Record] = []

        def flush() -> None:
            links = {link: self._links(table, link, [one for one, _ in held]) for link in wanted}
            for one, its in held:
                its.update({KEY: one}, **{link: found.get(one) for link, found in links.items()})
            rows.add([[text_of(its.get(column.name)) for column in columns] for _, its in held])
            held.clear()

        before = flushed = self._came
        for page in pages:
            rows.arrived(self._came - before)
            before = self._came
            held += page
            if len(held) + PAGE > TOGETHER or self._came - flushed > LARGEST_MESSAGE:
                flush()
                flushed = self._came
        if held:
            flush()

    @contextmanager
    def _in_time(self) -> Iterator[None]:
        try:
            with self._named():
                yield
        except NoConnectionError as error:
            if monotonic() < self._ends and not isinstance(error, _LateError):
                raise
            raise RefusedError(
                "There is more in this table than ChurnGrid can read in one go",
                f"It stopped after {LASTS // 60} minutes. Add HubSpot again as a new source, without this table "
                "or with fewer of its columns. Then remove this source.",
            ) from None

    def whole(self, table: Table, columns: Sequence[Column], give: Give, notes: Notes) -> None:
        with self._in_time():
            pages = self._listed(table, _properties(columns))
            self._give(table, columns, pages, Rows([c.shown for c in columns], give, notes))

    def since(
        self, table: Table, columns: Sequence[Column], changed: Column, until: str, give: Give, notes: Notes
    ) -> None:
        with self._in_time():
            when = [_when(changed, "GTE", until, BEFORE)]
            # What changed since the records were counted would not fit the number of them. It comes the next time
            if self._latest:
                when.append(_when(changed, "LTE", self._latest))
            pages = self._changed(table, _properties(columns), *when)
            self._give(table, columns, pages, Rows([c.shown for c in columns], give, notes))

    def state(self, table: Table, changed: Column, until: str | None) -> tuple[int, int, int, str | None]:
        with self._named():
            last = self._search(table, 1, sort=(changed.name, "DESCENDING"))
            moved = 0
            if until:
                since = _when(changed, "GTE", until, BEFORE)
                moved = self._search(table, 1, since, sort=(KEY, "ASCENDING"))["total"]
            self._latest = latest = next((its.get(changed.name) for _, its in _records(last)), None)
            # HubSpot itself writes it, so no record is without it
            return int(last["total"]), int(moved), 0, latest

    def sample(
        self, table: Table, columns: Sequence[Column] | None = None, seconds: int = 10
    ) -> tuple[Profile, bool] | None:
        """Those that changed last and the oldest, half of each, or as many of them as there is time for."""
        columns = columns or table.columns
        profile, every = Profile(), False
        names = _properties(columns)
        # What has been read by then still has to be put together
        enough = monotonic() + 0.7 * seconds

        def pages() -> Iterator[list[Record]]:
            nonlocal every
            seen: set[str] = set()
            sort = (table.changed.name if table.changed else KEY, "DESCENDING")
            after = None
            while len(seen) < SAMPLE // 2 and monotonic() < enough:
                said = self._search(table, FOUND, sort=sort, after=after)
                new = [one for one, _ in _records(said) if one not in seen]
                seen.update(new)
                yield from self._read(table, names, new)
                if not (after := _next(said)):
                    # The rest is as new as what a search does not know of yet
                    every = True
                    return
            for page in self._listed(table, names):
                yield [record for record in page if record[0] not in seen]
                seen.update(one for one, _ in page)
                if len(seen) >= SAMPLE or monotonic() > enough:
                    return

        ends = self._ends
        self._ends = min(ends, monotonic() + seconds)
        try:
            with self._named():
                self._give(table, columns, pages(), Rows([c.shown for c in columns], profile.add, Notes()))
        except NoConnectionError as error:
            if profile.rows and error.problem != "not-connected":
                every = False
            elif error.problem == "may-not-read":
                return None
            elif monotonic() >= self._ends and error.problem in ("no-answer", "broken-off"):
                # It is only slow, and other tables may be smaller
                self.nothing = "busy"
                return None
            else:
                raise
        finally:
            self._ends = ends
        if not profile.rows:
            profile.add(pa.record_batch([pa.array([], pa.string()) for _ in columns], names=[c.shown for c in columns]))
        return profile, every

    def count(self, table: Table, seconds: int = 10) -> int | None:
        with self._named():
            return int(self._search(table, 1, sort=(KEY, "ASCENDING"))["total"])


class _Records(Table):
    """`quoted` is the number of its kind at HubSpot."""

    def __init__(self, *about: Any, says_when: str, **more: Any) -> None:
        super().__init__(*about, **more)
        self._says_when = says_when

    @property
    def changed(self) -> Column | None:
        return next((c for c in self.columns if c.name == self._says_when), None)


def _records(said: dict[str, Any]) -> list[Record]:
    return [(str(one["id"]), one["properties"]) for one in said["results"]]


def _next(said: dict[str, Any]) -> str | None:
    """Where the next page starts, if there is one."""
    after = ((said.get("paging") or {}).get("next") or {}).get("after")
    return str(after) if after else None


def _properties(columns: Sequence[Column]) -> list[str]:
    return [column.name for column in columns if column.name != KEY and column.name not in LINKS]


def _when(changed: Column, how: str, moment: str, before: int = 0) -> tuple[str, str, str]:
    """A search takes a time in thousandths of a second."""
    return changed.name, how, str(round(datetime.fromisoformat(moment).timestamp() * 1000) - before)
