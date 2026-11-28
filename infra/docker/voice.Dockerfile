# syntax=docker/dockerfile:1.7-labs
# Arbio Station voice server (apps/voice, server only). Node 24, the server bundled by esbuild to
# apps/voice/dist/server/index.js (workspace packages and npm deps stay external), production
# dependencies only, non-root `node` user. Sessions and the intake outbox live in /data (volume).
# Build context: the repo root.
#   docker build -f infra/docker/voice.Dockerfile -t arbio-station-voice .

ARG NODE_VERSION=24.22.3

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate
WORKDIR /app

# ---- build ----
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --filter "@arbio-station/voice..."
COPY packages packages
COPY apps/voice apps/voice
RUN pnpm --filter "@arbio-station/voice..." build \
 && test -f apps/voice/dist/server/index.js
RUN mkdir -p /out/packages \
 && for d in packages/*/dist; do [ -d "$d" ] && mkdir -p "/out/$(dirname "$d")" && cp -r "$d" "/out/$d"; done; true
# The server bundle plus the runtime files it reads relative to apps/voice (voice fixtures, while
# the voice workstream still ships them).
RUN mkdir -p /out/voice/dist \
 && cp -r apps/voice/dist/server /out/voice/dist/server \
 && if [ -d apps/voice/fixtures ]; then cp -r apps/voice/fixtures /out/voice/fixtures; fi

# ---- runtime ----
FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001 DATA_DIR=/data OUTBOX_DIR=/data/outbox
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --ignore-scripts --filter "@arbio-station/voice..."
COPY --from=build /out/packages packages
COPY --from=build /out/voice/ apps/voice/
RUN mkdir -p /data && chown -R node:node /data
USER node
WORKDIR /app/apps/voice
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]
