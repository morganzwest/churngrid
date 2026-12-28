"""The private HTTP server of the reader and the engine. Only the app calls it, with a token for each job."""

import asyncio
import json
import os
import sys
from collections import Counter
from collections.abc import AsyncIterator, Callable, Coroutine, Mapping
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from churngrid_contract.models import EngineAbout, JobClaims, JobEvent
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from .errors import CannotDoError, told
from .tokens import TokenChecker, TokenRefusedError
from .work import where

LARGEST_BODY = 32 * 1024 * 1024
# Without the first two Windows writes its own files into the working folder. The last is how Python knows the
# processor when Windows is too busy to say, and Polars does not start without it
WINDOWS_NEEDS = ("SYSTEMROOT", "SYSTEMDRIVE", "PROCESSOR_ARCHITECTURE")
# How many threads they use can only be said before they start
COUNTING = ("POLARS_MAX_THREADS", "OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS")
LARGEST_LINE = 8 * 1024 * 1024
# Questions that are answered at once, inside this process
LARGEST_QUESTION = 4 * 1024 * 1024
QUESTIONS_AT_ONCE = 8
# So that others are still answered while one organisation asks a lot (T-20)
FOR_ONE_ORGANISATION = 4

type Answer = Callable[[JobClaims, dict[str, Any]], Any]


@dataclass(frozen=True)
class Limits:
    """For one job."""

    memory: int = 4 * 1024**3
    seconds: int = 3600
    # What the libraries that count may use. Without it each takes every processor there is
    threads: int = 4


def _refuse(status: int, problem: str, again: bool) -> Response:
    return _failed(status, {"type": "failed", "problem": problem, "again": again})


def _failed(status: int, about: dict[str, Any]) -> Response:
    event = JobEvent.model_validate(about)
    return Response(event.to_json(), status_code=status, media_type="application/json")


TAKEN = _refuse(503, "Every place is taken.", again=True)
TOO_LARGE = _refuse(413, "The request was too large.", again=False)
UNREADABLE = _refuse(400, "The request could not be read.", again=False)


def _read(body: bytes) -> dict[str, Any] | None:
    try:
        asked = json.loads(body)
    except (ValueError, RecursionError):
        return None
    return asked if isinstance(asked, dict) else None


async def _start(target: str, limits: Limits) -> asyncio.subprocess.Process:
    # The child gets what Python needs to start and nothing else from our own settings
    keep = ("PATH", "PYTHONPATH", "VIRTUAL_ENV", "LANG", "HOME", "TEMP", "TMP", "TMPDIR", *WINDOWS_NEEDS)
    # For an installation that trusts an authority of its own
    keep += ("SSL_CERT_FILE",)
    return await asyncio.create_subprocess_exec(
        sys.executable,
        "-m",
        "churngrid_service.work",
        target,
        str(limits.memory),
        str(limits.seconds),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        limit=LARGEST_LINE,
        env={name: os.environ[name] for name in keep if name in os.environ}
        | {name: str(limits.threads) for name in COUNTING},
    )


class Next:
    """The process for the next job, started early, because loading the libraries takes longer than most jobs do.

    Each process still does one job and ends. This one has been given nothing yet. There is never more than one."""

    def __init__(self) -> None:
        self._waiting: tuple[tuple[str, Limits], asyncio.subprocess.Process] | None = None
        self._busy = self._closed = False

    async def prepare(self, target: str, limits: Limits) -> None:
        if self._waiting or self._busy or self._closed:
            return
        self._busy = True
        try:
            child = await _start(target, limits)
        except OSError:
            # The job that needs it starts its own, and says what is wrong
            return
        finally:
            self._busy = False
        self._waiting = ((target, limits), child)
        if self._closed:
            await self.close()

    def take(self, target: str, limits: Limits) -> asyncio.subprocess.Process | None:
        """At most once each. Nothing if there is none, if it is for something else, or if it has ended by itself."""
        waiting, self._waiting = self._waiting, None
        if waiting is None or waiting[1].returncode is not None:
            return None
        if waiting[0] == (target, limits):
            return waiting[1]
        waiting[1].kill()
        return None

    async def close(self) -> None:
        self._closed = True
        waiting, self._waiting = self._waiting, None
        if waiting and waiting[1].returncode is None:
            waiting[1].kill()
            await waiting[1].wait()


def make_app(
    service: str,
    public_key: str,
    handlers: Mapping[str, tuple[str, Limits]],
    about: Callable[[], EngineAbout] | None = None,
    at_once: int | None = None,
    beat: float = 5,
    now: Mapping[str, Answer] | None = None,
    patience: float = 10,
) -> Starlette:
    """`handlers` maps a kind of job to `package.module:function` and its limits, all of which each may use.
    `now` maps a kind to a function that answers inside this process, within `patience` seconds."""
    checker = TokenChecker(public_key, service)
    places = asyncio.Semaphore(at_once or int(os.environ.get("CHURNGRID_AT_ONCE", "2")))
    ready = Next()
    # With several, the one that waits would mostly be of the wrong kind, and only get in the way of the job
    one_kind = len(handlers) == 1
    behind: set[asyncio.Task[None]] = set()
    asking: Counter[str] = Counter()
    threads = ThreadPoolExecutor(QUESTIONS_AT_ONCE)

    def in_background(work: Coroutine[Any, Any, None]) -> None:
        task = asyncio.create_task(work)
        behind.add(task)
        task.add_done_callback(behind.discard)

    async def health(_: Request) -> Response:
        return JSONResponse({"service": service})

    async def said(_: Request) -> Response:
        if about is None:
            return Response(status_code=404)
        return Response(about().to_json(), media_type="application/json")

    def allowed(request: Request, known: Mapping[str, Any]) -> Response | JobClaims:
        """The token and the kind, before anything is read."""
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        try:
            claims = checker.job(token if scheme == "Bearer" else "")
        except TokenRefusedError:
            return _refuse(401, "The token was not accepted.", again=False)
        if claims.kind not in known:
            return _refuse(501, "This is not available yet.", again=False)
        return claims

    async def body_of(request: Request, most: int) -> bytes | None:
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > most:
                return None
        return bytes(body)

    def full(claims: JobClaims) -> bool:
        return asking.total() >= QUESTIONS_AT_ONCE or asking[claims.org] >= FOR_ONE_ORGANISATION

    def think(claims: JobClaims, body: bytes) -> Response:
        """In a thread. Reading the question is part of it, because a large one takes a while."""
        asked = _read(body)
        if asked is None:
            return UNREADABLE
        return JSONResponse((now or {})[claims.kind](claims, asked))

    async def answer(request: Request) -> Response:
        claims = allowed(request, now or {})
        if isinstance(claims, Response):
            return claims
        # Looked at twice, so that nothing large is read for somebody who has to come back anyway
        if full(claims):
            return TAKEN
        body = await body_of(request, LARGEST_QUESTION)
        if body is None:
            return TOO_LARGE
        if full(claims):
            return TAKEN
        asking[claims.org] += 1
        work = asyncio.get_running_loop().run_in_executor(threads, think, claims, body)

        def finished(_: object) -> None:
            asking[claims.org] -= 1
            # Looked at even when nobody waits for it any more, or Python complains
            if not work.cancelled():
                work.exception()

        # A thread cannot be stopped, so its place is free only once it has really finished
        work.add_done_callback(finished)
        try:
            async with asyncio.timeout(patience):
                return await asyncio.shield(work)
        except TimeoutError:
            return _refuse(504, "This took too long to answer.", again=True)
        except CannotDoError as error:
            return _failed(422, told(error))
        except Exception as error:
            print(where(error), file=sys.stderr)
            return _refuse(500, "Something went wrong on our side.", again=True)

    async def jobs(request: Request) -> Response:
        claims = allowed(request, handlers)
        if isinstance(claims, Response):
            return claims
        body = await body_of(request, LARGEST_BODY)
        if body is None:
            return TOO_LARGE
        if _read(body) is None:
            return UNREADABLE
        if places.locked():
            return TAKEN
        await places.acquire()
        return StreamingResponse(_run(body, *handlers[claims.kind]), media_type="application/x-ndjson")

    async def _run(body: bytes, target: str, limits: Limits) -> AsyncIterator[bytes]:
        child = line = feeding = None
        try:
            child = ready.take(target, limits) or await _start(target, limits)
            assert child.stdin and child.stdout  # noqa: S101
            feeding = asyncio.create_task(_feed(child.stdin, body))
            if one_kind:
                in_background(ready.prepare(target, limits))
            ended = False
            async with asyncio.timeout(limits.seconds):
                line = asyncio.create_task(child.stdout.readline())
                while True:
                    done, _ = await asyncio.wait({line}, timeout=beat)
                    if not done:
                        # Says we are still here, and finds out if nobody is listening any more
                        yield b'{"type":"alive"}\n'
                        continue
                    text = line.result()
                    if not text:
                        break
                    ended = JobEvent.model_validate_json(text).type in ("done", "failed")
                    yield text
                    if ended:
                        break
                    line = asyncio.create_task(child.stdout.readline())
            await feeding
            if not ended:
                # Killed by the kernel for memory or time, or it crashed
                yield _last("The work was stopped because it needed too much memory or time.", again=False)
        except TimeoutError:
            yield _last("This took longer than one job may take.", again=False)
        finally:
            for waiting in (line, feeding):
                if waiting:
                    waiting.cancel()
            # In a task of its own. When the app hangs up, waiting here would be cut short and the place lost
            in_background(_end(child, places))

    @asynccontextmanager
    async def running(_: Starlette) -> AsyncIterator[None]:
        yield
        await ready.close()
        await asyncio.gather(*behind, return_exceptions=True)

    return Starlette(
        lifespan=running,
        routes=[
            Route("/health", health),
            Route("/about", said),
            Route("/jobs", jobs, methods=["POST"]),
            Route("/now", answer, methods=["POST"]),
        ],
    )


async def _end(child: asyncio.subprocess.Process | None, places: asyncio.Semaphore) -> None:
    """Hanging up is how a job is cancelled. Its place is free only once its process has really gone."""
    try:
        if child and child.returncode is None:
            child.kill()
            await child.wait()
    finally:
        places.release()


async def _feed(pipe: asyncio.StreamWriter, body: bytes) -> None:
    try:
        pipe.write(body)
        await pipe.drain()
    except (BrokenPipeError, ConnectionResetError):
        pass
    finally:
        pipe.close()


def _last(problem: str, again: bool) -> bytes:
    event = JobEvent.model_validate({"type": "failed", "problem": problem, "again": again})
    return event.to_json().encode() + b"\n"


def run(app: Starlette) -> None:
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("CHURNGRID_HOST", "0.0.0.0"),  # noqa: S104
        port=int(os.environ.get("CHURNGRID_PORT", "8000")),
        access_log=False,
        server_header=False,
        date_header=False,
    )
