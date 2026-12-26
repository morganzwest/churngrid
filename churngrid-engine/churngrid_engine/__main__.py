import os

from churngrid_service.server import make_app, run

from churngrid_engine import about

# Each kind of job is added with the task that builds it
run(make_app("engine", os.environ["CHURNGRID_TOKEN_PUBLIC_KEY"], {}, about))
