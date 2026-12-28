"""Reads and writes the files of a version, and keeps the ones used lately, so a score is quick (11.2)."""

import threading
from collections import OrderedDict
from collections.abc import Callable

from churngrid_contract.models import Bundle, FilePass
from churngrid_service.files import fetch, send

from .bundles import LARGEST, MANIFEST, MODEL, Version, open_bundle


def fetched(given: Bundle, wait: float = 60) -> dict[str, bytes]:
    files = {}
    for name, one in ((MANIFEST, given.manifest), (MODEL, given.model)):
        with fetch(one, LARGEST[name], wait) as file:
            files[name] = file.read()
    return files


def saved(files: dict[str, bytes], manifest: FilePass, model: FilePass) -> None:
    for name, one in ((MANIFEST, manifest), (MODEL, model)):
        send(one, [files[name]])


type Get = Callable[[Bundle], dict[str, bytes]]


class Kept:
    """Versions in memory, by organisation and fingerprint (SEC-4). The one unused for longest goes first."""

    def __init__(self, most: int = 256 * 1024**2, get: Get = lambda given: fetched(given, wait=5)) -> None:
        self._most, self._size, self._get = most, 0, get
        self._lock = threading.Lock()
        self._held: OrderedDict[tuple[str, str], tuple[Version, int]] = OrderedDict()
        # Whoever asks for a version that is being opened waits for it
        self._opening: dict[tuple[str, str], threading.Lock] = {}

    def version(self, organisation: str, given: Bundle) -> Version:
        key = (organisation, given.fingerprint)
        with self._lock:
            opening = self._opening.setdefault(key, threading.Lock())
        with opening:
            with self._lock:
                if key in self._held:
                    self._held.move_to_end(key)
                    return self._held[key][0]
            try:
                files = self._get(given)
                # One record is not worth sharing out
                version, size = (
                    open_bundle(files, given.fingerprint, threads=1),
                    sum(map(len, files.values())),
                )
                with self._lock:
                    # When the first try fails, two who waited can both open it
                    self._size += size - self._held.get(key, (None, 0))[1]
                    self._held[key] = (version, size)
                    while self._size > self._most and len(self._held) > 1:
                        self._size -= self._held.popitem(last=False)[1][1]
            finally:
                with self._lock:
                    self._opening.pop(key, None)
            return version
