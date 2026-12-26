import os

from churngrid_service.server import make_app, run

# Each kind of reading is added with the task that builds it
run(make_app("reader", os.environ["CHURNGRID_TOKEN_PUBLIC_KEY"], {}))
