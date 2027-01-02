# The console as Next.js packs it: a small server and the files of the pages.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /src
RUN npm install --global pnpm@12.31.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm install --offline --frozen-lockfile && pnpm --filter @churngrid/console build

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*
WORKDIR /app
COPY --from=build /src/apps/console/.next/standalone .
COPY --from=build /src/apps/console/.next/static apps/console/.next/static
# Longer than the front door keeps an idle connection, so that this end never lets go first
ENV KEEP_ALIVE_TIMEOUT=130000
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
USER 10001:10001
CMD ["node", "apps/console/server.js"]
