import os

from churngrid_service.server import Limits, make_app, run

from churngrid_engine import about

# Each kind of job is added with the task that builds it
JOBS = {
    "prepare": ("churngrid_engine.prepare.jobs:run", Limits(seconds=900)),
}

run(make_app("engine", os.environ["CHURNGRID_TOKEN_PUBLIC_KEY"], JOBS, about))
