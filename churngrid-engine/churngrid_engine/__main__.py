import os

from churngrid_service.server import Limits, make_app, run

from churngrid_engine import about
from churngrid_engine.models.jobs import score_one

# Each kind of job is added with the task that builds it
JOBS = {
    "prepare": ("churngrid_engine.prepare.jobs:run", Limits(seconds=900)),
    "train": ("churngrid_engine.models.jobs:train_version", Limits()),
    "score": ("churngrid_engine.models.jobs:score_everybody", Limits(seconds=900)),
    "watch": ("churngrid_engine.watching.jobs:run", Limits(seconds=900)),
}

run(make_app("engine", os.environ["CHURNGRID_TOKEN_PUBLIC_KEY"], JOBS, about, now={"score": score_one}))
