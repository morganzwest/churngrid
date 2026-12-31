# One program in one file, on Node and nothing else. PROGRAM is api, worker, prepare, first-owner or guard.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /src
RUN npm install --global pnpm@12.18.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && node scripts/build.mjs

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
ARG PROGRAM
# Nothing at run time needs a package manager
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*
WORKDIR /app
COPY --from=build /src/dist/${PROGRAM}.mjs main.mjs
COPY --from=build /src/dist/migrations migrations
COPY --from=build /src/dist/fonts fonts
ENV NODE_ENV=production CHURNGRID_MIGRATIONS=/app/migrations CHURNGRID_FONTS=/app/fonts
# Last, because everything before it can be used again for the next release
ARG CHURNGRID_RELEASE=
ENV CHURNGRID_RELEASE=${CHURNGRID_RELEASE}
USER 10001:10001
CMD ["node", "main.mjs"]
