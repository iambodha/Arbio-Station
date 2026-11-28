# Local development and verification

Use Node 24 (`.nvmrc`, 24.22.3) and pnpm 10.30.3 (`corepack enable`). Node ≥ 22.7 also works
locally. CI runs Node 24.

```sh
nvm use && corepack enable
pnpm install --frozen-lockfile   # `prepare` points git at .githooks (pre-commit = pnpm check)
pnpm verify
```

## Root scripts

| Script | What it does |
|---|---|
| `pnpm dev` | Starts api (:8787), voice (:3001), guest (:5174), ops (:5175) and the dev proxy on **http://localhost:4000** |
| `pnpm dev:api` / `dev:voice` / `dev:guest` / `dev:ops` | One service, without the proxy |
| `pnpm build` | `pnpm -r build` (every workspace that has a build) |
| `pnpm typecheck` | `pnpm -r typecheck` |
| `pnpm lint` | `pnpm -r lint` (Biome in every workspace) |
| `pnpm test` | `pnpm -r test`, then `pnpm test:scripts` (node:test for `scripts/`) |
| `pnpm check` | typecheck + lint + test. The pre-commit hook runs it. |
| `pnpm smoke` | Boots the API on port 58020 with on-disk PGlite in a temp dir and random secrets, checks `/health` → 200 and `/tickets` → 401, stops it and deletes the dir (about 3 s) |
| `pnpm verify` | `verify:scripts` (syntax of the root scripts), build, check, smoke. This is what CI runs. |
| `pnpm check:env` | Offline env file validation (below) |
| `pnpm staff:create` / `staff:reset` | `pnpm --filter @arbio-station/api staff:create --` / `staff:reset --` |

Browser end-to-end tests and the billable provider smoke tests (`apps/voice`
`test:providers:live`) are opt-in and never run in `verify` or CI.

## The dev proxy (`scripts/dev.mjs`, `scripts/lib/proxy.mjs`)

Browsers talk to one origin (ARCHITECTURE.md §3):

| Path | Upstream | Notes |
|---|---|---|
| `/api/*` | api :8787 | prefix stripped (`/api/tickets` → `/tickets`) |
| `/voice/*` | voice :3001 | prefix stripped. WebSocket upgrades pass through. |
| `/ops/*` | ops Vite :5175 | Vite `base: '/ops/'`. HMR WebSocket passes through. `/ops` redirects to `/ops/`. |
| `/*` | guest Vite :5174 | HMR WebSocket passes through |

- The `Host` header is kept (`localhost:4000`). `X-Forwarded-For/Proto/Host` are set, and so is
  `X-Forwarded-Prefix` for `/api` and `/voice`.
- Page loads on `127.0.0.1:4000` or `[::1]:4000` are redirected to `localhost:4000`, so cookies,
  CORS and Origin checks always see the same origin.
- SSE streams are not buffered. An upstream that is down answers 502
  `{"error":{"code":"UPSTREAM_UNAVAILABLE"}}`.
- Output is prefixed `[api]`, `[voice]`, `[guest]`, `[ops]`, `[proxy]`.
- If one service exits, the others are stopped too. Ctrl+C stops every process tree: SIGTERM,
  then SIGKILL after 5 s.
- `DEV_PROXY_PORT` changes the proxy port. The app ports are fixed by each app's config.
- `pnpm dev` starts even without voice provider keys or `apps/voice/.env.local`. It prints a hint
  when `apps/api/.env` is missing, and the API then refuses to start, naming the missing secrets.

## Env files

Each app has its own template. `.env.example` files never hold values.

| App | Template | Local file | Required |
|---|---|---|---|
| api | `apps/api/.env.example` | `apps/api/.env` | `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `INTAKE_WEBHOOK_SECRET`, `VOICE_GRANT_SECRET` (≥ 32 bytes, all different). In production also `DATABASE_URL`, https `PUBLIC_BASE_URL`/`BETTER_AUTH_URL`, `ALLOWED_ORIGINS`. |
| voice | `apps/voice/.env.example` | `apps/voice/.env.local` | `ARBIO_API_URL`, `INTAKE_WEBHOOK_SECRET`, `VOICE_GRANT_SECRET` (same values as the api). Provider keys are optional. |
| guest | `apps/guest/.env.example` | `apps/guest/.env.local` | nothing (`VITE_API_URL`/`VITE_VOICE_URL` default to `/api` and `/voice`) |
| ops | `apps/ops/.env.example` | `apps/ops/.env.local` | nothing (same as guest) |
| docker-compose | `.env.example` | `.env` | `DOMAIN`, `ACME_EMAIL`, `POSTGRES_PASSWORD`, the four secrets |

```sh
pnpm check:env                                   # every default file above that exists
pnpm check:env --api apps/api/.env --voice apps/voice/.env.local
pnpm check:env --compose /opt/arbio-station/.env
```

`check:env` reads only the files you name, not the shell environment. It reports names and
problems, never values. It checks:

- required variables;
- secrets: at least 32 bytes and all different;
- URLs, origins, e-mail lists and enums parse;
- production rules;
- names not documented in the app's `.env.example` (typos, removed variables such as `DEMO_MODE`);
- any `VITE_` variable other than `VITE_API_URL`/`VITE_VOICE_URL`, since everything `VITE_` ships to the
  browser;
- `INTAKE_WEBHOOK_SECRET` and `VOICE_GRANT_SECRET` hold the same values in the api and voice files.

It does not test provider connectivity. Each app still validates its own configuration when it
starts.

## Lint (Biome 2.6.9)

Each workspace has its own `biome.json`, and `lint` runs `biome lint .` (or `biome check .` in
`api`, `tickets`, `api-client` and `notify`, which also enforce formatting). The newer workspaces
(`apps/voice`, `apps/guest`, `apps/ops`, `packages/ui`, `packages/voice-client`,
`packages/voice-protocol`) use a lenient start:

- the recommended rules, minus the ones the code violated when Biome was introduced;
- the formatter is configured (`pnpm format` writes) but not enforced;
- import sorting (assist) is off.

Rules turned off, to re-enable one by one (follow-ups):

| Workspace | Rules off |
|---|---|
| apps/voice | a11y/noSvgWithoutTitle, a11y/useAriaPropsSupportedByRole, a11y/useMediaCaption, a11y/useSemanticElements, complexity/noUselessEscapeInRegex, complexity/useLiteralKeys, complexity/useMathMinMax, complexity/useOptionalChain, correctness/noUnsafeOptionalChaining, correctness/noUnusedImports, correctness/noVoidTypeReturn, correctness/useExhaustiveDependencies, style/noNonNullAssertion, style/useImportType, style/useTemplate, suspicious/noArrayIndexKey, suspicious/noAssignInExpressions, suspicious/noControlCharactersInRegex, suspicious/noPrototypeBuiltins |
| apps/guest | a11y/useMediaCaption, a11y/useSemanticElements, correctness/useExhaustiveDependencies, style/noNonNullAssertion, suspicious/noArrayIndexKey, suspicious/noAssignInExpressions, suspicious/noConfusingVoidType, suspicious/useIterableCallbackReturn |
| apps/ops | a11y/noAutofocus, a11y/noLabelWithoutControl, a11y/useAriaPropsSupportedByRole, a11y/useKeyWithClickEvents, a11y/useSemanticElements, complexity/noCommaOperator, complexity/useMathMinMax, correctness/useExhaustiveDependencies, style/noNonNullAssertion, style/useTemplate, suspicious/noArrayIndexKey, suspicious/noAssignInExpressions |
| packages/ui | a11y/useAriaPropsSupportedByRole, a11y/useKeyWithClickEvents, suspicious/useIterableCallbackReturn |
| packages/voice-client | complexity/noExtraBooleanCast, complexity/useOptionalChain, correctness/noUnsafeOptionalChaining, correctness/noUnusedPrivateClassMembers, correctness/useExhaustiveDependencies, style/useImportType |
| packages/voice-protocol | none |

The a11y rules and `correctness/useExhaustiveDependencies` matter most. Biome is a root
devDependency, so every workspace resolves the same binary.

## CI (`.github/workflows/ci.yml`)

CI runs on pushes and pull requests to `myron_version`, `integration` and `main`. It uses Node 24 from
`.nvmrc` and pnpm from `packageManager`. Actions are pinned to commit SHAs, and checkout runs
with `persist-credentials: false`.

- **verify**: `install --frozen-lockfile`, script syntax, build, typecheck, lint, test, smoke,
  `check:env --compose` and `docker compose config` against a throwaway `.env`.
- **images**: `docker build` of `infra/docker/{api,voice,web}.Dockerfile` (no push).

## Docker

See [docs/product/RUNBOOK.md](product/RUNBOOK.md). The images:

- `infra/docker/api.Dockerfile`: Node 24 slim, production dependencies of the api's
  workspace graph, compiled `dist/`, the Drizzle migrations, `arbio_data/data`. It runs as `node` with
  `--require @aikidosec/firewall/instrument`.
- `infra/docker/voice.Dockerfile`: the esbuild server bundle (`apps/voice/dist/server`) plus
  production dependencies. It runs as `node` and binds `HOST=0.0.0.0` inside the compose network.
- `infra/docker/web.Dockerfile`: Vite builds of guest and ops served by Caddy on :8080 (`/ops/*`
  → ops, `/*` → guest, SPA fallbacks, immutable caching for hashed assets).
