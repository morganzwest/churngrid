# Keeps the backups. The same PostgreSQL as the database itself, because a backup only opens with its own version.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /src
RUN npm install --global pnpm@12.18.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && node scripts/build.mjs

FROM postgres:19-alpine@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
RUN install -d -o postgres -g postgres -m 700 /scratch
WORKDIR /app
COPY --from=build /src/dist/backup.mjs main.mjs
ENV NODE_ENV=production
ARG CHURNGRID_RELEASE=
ENV CHURNGRID_RELEASE=${CHURNGRID_RELEASE}
USER postgres
ENTRYPOINT ["node", "main.mjs"]
CMD []
