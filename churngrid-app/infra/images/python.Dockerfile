# The reader or the engine. `project` is the folder of either, and `shared` is python/ in churngrid-app.
FROM python:3.14-slim@sha256:6d1ef73b35eb9aa9e2e268517bc82e2e8ec7a74dbac397b46c70b020331084d0 AS build
RUN pip install --no-cache-dir uv==0.14.0
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/env
# The same folders as on a developer's machine, because the lock file names them
COPY --from=shared contract /src/churngrid-app/python/contract
COPY --from=shared service /src/churngrid-app/python/service
ARG HOME_FOLDER
COPY --from=project . /src/${HOME_FOLDER}
WORKDIR /src/${HOME_FOLDER}
RUN uv sync --frozen --no-dev --no-editable

# Runs the tests where the program really is shut in. Never part of an installation
FROM build AS tests
RUN uv sync --frozen --no-editable
USER 10001:10001
CMD ["/env/bin/python", "-B", "-m", "pytest", "-p", "no:cacheprovider", "tests"]

FROM python:3.14-slim@sha256:6d1ef73b35eb9aa9e2e268517bc82e2e8ec7a74dbac397b46c70b020331084d0
ARG MODULE
# The path has the version of Python in it, so Python is asked for it. The build fails if pip is still there
RUN rm -rf "$(python -B -c 'import sysconfig; print(sysconfig.get_path("purelib"))')"/pip* /usr/local/bin/pip*
RUN python -B -c 'import importlib.util as i, shutil, sys; sys.exit("pip is still there" if i.find_spec("pip") or shutil.which("pip") or shutil.which("pip3") else 0)'
RUN apt-get purge -y --allow-remove-essential apt || true
COPY --from=build /env /env
RUN mkdir --mode=700 /scratch && chown 10001:10001 /scratch
ENV PATH=/env/bin:/usr/local/bin:/usr/bin:/bin PYTHONUNBUFFERED=1 MODULE=${MODULE}
# For the questions that the server answers itself. Without these each library takes every processor there is
ENV POLARS_MAX_THREADS=2 OPENBLAS_NUM_THREADS=2 OMP_NUM_THREADS=2
USER 10001:10001
CMD ["sh", "-c", "exec python -m ${MODULE}"]
