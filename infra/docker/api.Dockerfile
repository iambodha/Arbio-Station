# syntax=docker/dockerfile:1.7-labs
# Arbio Station API (apps/api + its workspace packages). Node 24, pnpm, compiled to dist/,
# production dependencies only, non-root `node` user, Aikido Zen preloaded.
# Build context: the repo root.
#   docker build -f infra/docker/api.Dockerfile -t arbio-station-api .
# Normally built and run by docker-compose.yml.

ARG NODE_VERSION=24.22.3

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate
WORKDIR /app

# ---- build: install the api's workspace graph, compile it ----
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --filter "@arbio-station/api..."
COPY packages packages
COPY apps/api apps/api
RUN pnpm --filter "@arbio-station/api..." build
# Collect only the compiled output of every workspace package (whatever the api depends on).
RUN mkdir -p /out/packages \
 && for d in packages/*/dist; do [ -d "$d" ] && mkdir -p "/out/$(dirname "$d")" && cp -r "$d" "/out/$d"; done; true

# ---- runtime: production dependencies only ----
FROM base AS runtime
ENV NODE_ENV=production PORT=8787 \
    ARBIO_DATA_DIR=/app/arbio_data/data \
    ATTACHMENTS_DIR=/data/attachments
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --ignore-scripts --filter "@arbio-station/api..."
COPY --from=build /out/packages packages
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/drizzle apps/api/drizzle
# Arbio's reference data (read-only PMS stand-in), server-side only.
COPY arbio_data/data arbio_data/data
RUN mkdir -p /data/attachments && chown -R node:node /data
USER node
WORKDIR /app/apps/api
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--require", "@aikidosec/firewall/instrument", "dist/index.js"]
