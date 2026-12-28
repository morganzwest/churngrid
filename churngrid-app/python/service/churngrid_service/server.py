"""The private HTTP server of the reader and the engine. Only the app calls it, with a token for each job."""

import asyncio
import json
import os
import sys
from collections.abc import AsyncIterator, Callable, Mapping
from dataclasses import dataclass

from churngrid_contract.models import EngineAbout, JobEvent
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from .tokens import TokenChecker, TokenRefusedError

LARGEST_BODY = 32 * 1024 * 1024
# Without these Windows writes its own files into the working folder
WINDOWS_NEEDS = ("SYSTEMROOT", "SYSTEMDRIVE")
LARGEST_LINE = 8 * 1024 * 1024


@dataclass(frozen=True)
class Limits:
    """For one job."""

    memory: int = 4 * 1024**3
    seconds: int = 3600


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
) -> Starlette:
    """`handlers` maps a kind of job to `package.module:function` and its limits, all of which each may use."""
    checker = TokenChecker(public_key, service)
    places = asyncio.Semaphore(at_once or int(os.environ.get("CHURNGRID_AT_ONCE", "2")))
    endings: set[asyncio.Task[None]] = set()

    async def health(_: Request) -> Response:
        return JSONResponse({"service": service})

    async def said(_: Request) -> Response:
        if about is None:
            return Response(status_code=404)
        return Response(about().to_json(), media_type="application/json")

    async def jobs(request: Request) -> Response:
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        try:
            claims = checker.job(token if scheme == "Bearer" else "")
        except TokenRefusedError:
            return _refuse(401, "The token was not accepted.", again=False)
        found = handlers.get(claims.kind)
        if found is None:
            return _refuse(501, "This is not available yet.", again=False)
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > LARGEST_BODY:
                return _refuse(413, "The request was too large.", again=False)
        try:
            if not isinstance(json.loads(body), dict):
                raise ValueError
        except ValueError:
            return _refuse(400, "The request could not be read.", again=False)
        if places.locked():
            return _refuse(503, "Every place is taken.", again=True)
        await places.acquire()
        return StreamingResponse(_run(bytes(body), *found), media_type="application/x-ndjson")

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
                env={name: os.environ[name] for name in keep if name in os.environ},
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
