# syntax=docker/dockerfile:1.7
# Образ backend: один артефакт, три роли — api (HTTP), worker (очередь) и migrate (Job).
# Роль выбирается командой запуска, см. compose.yaml (архитектура §6, ADR-02).
ARG NODE_VERSION=26
ARG NODE_IMAGE=node:${NODE_VERSION}-alpine
ARG PNPM_VERSION=10.28.0

FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION
# В Node 25+ corepack не входит в поставку — ставим pnpm явно.
RUN npm install -g pnpm@${PNPM_VERSION} && pnpm config set store-dir /pnpm-store
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
RUN --mount=type=cache,id=pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --filter @imbc/api...
COPY tsconfig.base.json turbo.json ./
COPY packages/contracts packages/contracts
COPY apps/api apps/api
RUN pnpm --filter @imbc/contracts build && pnpm --filter @imbc/api build
# Только production-зависимости api и собранный @imbc/contracts.
RUN --mount=type=cache,id=pnpm,target=/pnpm-store \
    pnpm --filter @imbc/api deploy --legacy --prod /out
COPY infrastructure/docker/prune-api-exceljs-browser.cjs /tmp/prune-api-exceljs-browser.cjs
RUN node /tmp/prune-api-exceljs-browser.cjs /out

FROM ${NODE_IMAGE} AS runtime
ARG RELEASE_REVISION
# An unversioned local image does not claim a release. The value is public Git metadata.
RUN if [ -n "$RELEASE_REVISION" ]; then \
      [ "${#RELEASE_REVISION}" = 40 ] && ! echo "$RELEASE_REVISION" | grep -q '[^0-9a-f]' && \
      mkdir -p /app && echo "$RELEASE_REVISION" > /app/RELEASE_REVISION; \
    fi
ENV NODE_ENV=production
WORKDIR /app
# Runtime starts with Node directly. npm and npx are only needed in the build stage.
# Alpine 3.24 carries the OpenSSL security fixes in release 3.5.9-r1.
RUN apk upgrade --no-cache && \
    apk add --no-cache tini 'zlib>=1.4-r0' 'libcrypto3>=3.5.9-r1' 'libssl3>=3.5.9-r1' && \
    rm -rf /usr/local/lib/node_modules/npm && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build --chown=node:node /out ./
COPY infrastructure/technical-requirements/check-bff-readiness.mjs /app/check-str-readiness.mjs
USER node
EXPOSE 3001 3002
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
