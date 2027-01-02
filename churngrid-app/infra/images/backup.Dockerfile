# Keeps the backups. The same PostgreSQL as the database itself, because a backup only opens with its own version.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /src
RUN npm install --global pnpm@12.31.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && node scripts/build.mjs

FROM postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /usr/lib/libatomic.so.1 /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
# The build fails if Node needs another library that PostgreSQL's image does not have
RUN node --version
RUN install -d -o postgres -g postgres -m 700 /scratch
WORKDIR /app
COPY --from=build /src/dist/backup.mjs main.mjs
ENV NODE_ENV=production
ARG CHURNGRID_RELEASE=
ENV CHURNGRID_RELEASE=${CHURNGRID_RELEASE}
USER postgres
ENTRYPOINT ["node", "main.mjs"]
CMD []
