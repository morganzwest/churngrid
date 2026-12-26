import os

from churngrid_service.server import Limits, make_app, run

# The program that opens a file has tighter limits of its own (`reading`)
LIMITS = Limits(memory=4 * 1024**3, seconds=3600)
run(make_app("reader", os.environ["CHURNGRID_TOKEN_PUBLIC_KEY"], {"read": ("churngrid_reader.jobs:run", LIMITS)}))
