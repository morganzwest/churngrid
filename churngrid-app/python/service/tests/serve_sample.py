"""A real server with sample jobs, for the TypeScript client's test. Prints its port."""

import asyncio
import sys

import uvicorn

from churngrid_service.server import Limits, make_app

handlers = {
    kind: (f"sample_work:{name}", Limits(seconds=20))
    for kind, name in {"train": "add", "score": "refuse", "drift": "slow"}.items()
}


async def main() -> None:
    app = make_app("engine", sys.argv[1], handlers, beat=0.1)
    server = uvicorn.Server(uvicorn.Config(app, port=0, log_level="error"))
    serving = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.01)
    print(server.servers[0].sockets[0].getsockname()[1], flush=True)
    await serving


asyncio.run(main())
