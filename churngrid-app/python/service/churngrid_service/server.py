"""The private HTTP server of the reader and the engine. Only the app calls it, with a token for each job."""

import asyncio
import json
import os
import sys
from collections.abc import AsyncIterator, Callable, Mapping
from dataclasses import dataclass
from typing import Any

from churngrid_contract.models import EngineAbout, JobClaims, JobEvent
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from .errors import CannotDoError
from .tokens import TokenChecker, TokenRefusedError
from .work import where

LARGEST_BODY = 32 * 1024 * 1024
# Without these Windows writes its own files into the working folder
WINDOWS_NEEDS = ("SYSTEMROOT", "SYSTEMDRIVE")
# How many threads they use can only be said before they start
COUNTING = ("POLARS_MAX_THREADS", "OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS")
LARGEST_LINE = 8 * 1024 * 1024
# Questions that are answered at once, inside this process
LARGEST_QUESTION = 4 * 1024 * 1024
QUESTIONS_AT_ONCE = 8

type Answer = Callable[[JobClaims, dict[str, Any]], Any]


@dataclass(frozen=True)
class Limits:
    """For one job."""

    memory: int = 4 * 1024**3
    seconds: int = 3600
    # What the libraries that count may use. Without it each takes every processor there is
    threads: int = 4


def _refuse(status: int, problem: str, again: bool) -> Response:
    event = JobEvent.model_validate({"type": "failed", "problem": problem, "again": again})
    return Response(event.to_json(), status_code=status, media_type="application/json")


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
    endings: set[asyncio.Task[None]] = set()
    asking = asyncio.Semaphore(QUESTIONS_AT_ONCE)

    async def health(_: Request) -> Response:
        return JSONResponse({"service": service})

    async def said(_: Request) -> Response:
        if about is None:
            return Response(status_code=404)
        return Response(about().to_json(), media_type="application/json")

    async def opened(request: Request, known: Mapping[str, Any], most: int) -> Response | tuple[JobClaims, bytes, Any]:
        """The checks before any work: the token, the kind, the size and the shape."""
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        try:
            claims = checker.job(token if scheme == "Bearer" else "")
        except TokenRefusedError:
            return _refuse(401, "The token was not accepted.", again=False)
        if claims.kind not in known:
            return _refuse(501, "This is not available yet.", again=False)
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > most:
                return _refuse(413, "The request was too large.", again=False)
        try:
            asked = json.loads(body)
            if not isinstance(asked, dict):
                raise ValueError
        except (ValueError, RecursionError):
            return _refuse(400, "The request could not be read.", again=False)
        return claims, bytes(body), asked

    def finished(work: asyncio.Task[Any]) -> None:
        asking.release()
        # Looked at even when nobody waits for it any more, or Python complains
        if not work.cancelled():
            work.exception()

    async def answer(request: Request) -> Response:
        found = await opened(request, now or {}, LARGEST_QUESTION)
        if isinstance(found, Response):
            return found
        claims, _, asked = found
        if asking.locked():
            return _refuse(503, "Every place is taken.", again=True)
        await asking.acquire()
        # A thread cannot be stopped, so its place is free only once it has really finished
        work = asyncio.create_task(asyncio.to_thread((now or {})[claims.kind], claims, asked))
        work.add_done_callback(finished)
        try:
            async with asyncio.timeout(patience):
                return JSONResponse(await asyncio.shield(work))
        except TimeoutError:
            return _refuse(504, "This took too long to answer.", again=True)
        except CannotDoError as error:
            return _refuse(422, str(error)[:500], again=False)
        except Exception as error:
            print(where(error), file=sys.stderr)
            return _refuse(500, "Something went wrong on our side.", again=True)

    async def jobs(request: Request) -> Response:
        found = await opened(request, handlers, LARGEST_BODY)
        if isinstance(found, Response):
            return found
        claims, body, _ = found
        if places.locked():
            return _refuse(503, "Every place is taken.", again=True)
        await places.acquire()
        return StreamingResponse(_run(body, *handlers[claims.kind]), media_type="application/x-ndjson")

    async def _run(body: bytes, target: str, limits: Limits) -> AsyncIterator[bytes]:
        # The child gets what Python needs to start and nothing else from our own settings
        keep = ("PATH", "PYTHONPATH", "VIRTUAL_ENV", "LANG", "HOME", "TEMP", "TMP", "TMPDIR", *WINDOWS_NEEDS)
        child = line = feeding = None
        try:
            child = await asyncio.create_subprocess_exec(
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
            assert child.stdin and child.stdout  # noqa: S101
            feeding = asyncio.create_task(_feed(child.stdin, body))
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
            tidying = asyncio.create_task(_end(child, places))
            endings.add(tidying)
            tidying.add_done_callback(endings.discard)

    return Starlette(
        routes=[
            Route("/health", health),
            Route("/about", said),
            Route("/jobs", jobs, methods=["POST"]),
            Route("/now", answer, methods=["POST"]),
        ]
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
