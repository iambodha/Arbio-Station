# syntax=docker/dockerfile:1.7-labs
# Static web image: the guest app (served at /) and the operator app (served at /ops/), built with
# Vite and served by Caddy on :8080 with SPA fallbacks. No secrets: everything here is public.
# TLS is terminated by the edge Caddy (infra/Caddyfile), not here.
# Build context: the repo root.
#   docker build -f infra/docker/web.Dockerfile -t arbio-station-web .

ARG NODE_VERSION=24.22.3
ARG CADDY_VERSION=2.10.2

FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts \
      --filter "@arbio-station/guest..." --filter "@arbio-station/ops..."
COPY packages packages
COPY apps/guest apps/guest
COPY apps/ops apps/ops
# Optional public overrides (default: same-origin /api and /voice).
ARG VITE_API_URL
ARG VITE_VOICE_URL
RUN pnpm --filter "@arbio-station/guest..." --filter "@arbio-station/ops..." build \
 && test -f apps/guest/dist/index.html && test -f apps/ops/dist/index.html

FROM caddy:${CADDY_VERSION}-alpine AS runtime
COPY infra/web.Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/guest/dist /srv/guest
COPY --from=build /app/apps/ops/dist /srv/ops
# Non-root; Caddy's own state (instance id, locks) goes to /tmp since nothing here is persistent.
ENV XDG_DATA_HOME=/tmp/caddy-data XDG_CONFIG_HOME=/tmp/caddy-config
USER 1000:1000
EXPOSE 8080
