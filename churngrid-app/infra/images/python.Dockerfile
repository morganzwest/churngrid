# The reader or the engine. `project` is the folder of either, and `shared` is python/ in churngrid-app.
FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS build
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

FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f
ARG MODULE
RUN rm -rf /usr/local/lib/python3.13/site-packages/pip* /usr/local/bin/pip* && apt-get purge -y --allow-remove-essential apt || true
COPY --from=build /env /env
RUN mkdir --mode=700 /scratch && chown 10001:10001 /scratch
ENV PATH=/env/bin:/usr/local/bin:/usr/bin:/bin PYTHONUNBUFFERED=1 MODULE=${MODULE}
# For the questions that the server answers itself. Without these each library takes every processor there is
ENV POLARS_MAX_THREADS=2 OPENBLAS_NUM_THREADS=2 OMP_NUM_THREADS=2
USER 10001:10001
CMD ["sh", "-c", "exec python -m ${MODULE}"]
