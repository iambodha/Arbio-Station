# syntax=docker/dockerfile:1.7-labs
# Arbio Station API (apps/api + packages/tickets). Node 24, pnpm, compiled to dist/, production
# dependencies only, runs as the non-root `node` user with Aikido Zen preloaded.
#   docker build -t arbio-api .
#   docker run -p 8787:8787 --env-file apps/api/.env arbio-api

ARG NODE_VERSION=24.22.3

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate
WORKDIR /app

# ---- build: full workspace install, compile tickets + api-client + api ----
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY packages/contracts packages/contracts
COPY packages/tickets packages/tickets
COPY packages/api-client packages/api-client
COPY apps/api apps/api
RUN pnpm -r --filter @arbio-station/contracts --filter @arbio-station/tickets --filter @arbio-station/api build

# ---- runtime: production dependencies of the api only ----
FROM base AS runtime
ENV NODE_ENV=production PORT=8787
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts --filter @arbio-station/api... \
  && pnpm store prune
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/packages/tickets/dist packages/tickets/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/drizzle apps/api/drizzle
# Arbio's data pack (read-only). Contains invented demo codes only (see SECURITY.md).
COPY arbio_data/data arbio_data/data
RUN chown -R node:node /app
USER node
WORKDIR /app/apps/api
EXPOSE 8787
CMD ["node", "--require", "@aikidosec/firewall/instrument", "dist/index.js"]
