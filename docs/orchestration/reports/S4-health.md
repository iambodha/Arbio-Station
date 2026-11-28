# S4 — build/test health + branch matrix

Date: 2026-11-28  
Worktree: `D:\Arbio-Station\.wt\survey-health` detached at `origin/integration` `c3401bffbd1bbcebdc65ecc875844dd181723030`  
Environment: Windows 11 (`win32 10.0.26100`), Node `v22.23.2`, pnpm `10.30.3`, 16 CPU / 15 GiB RAM. The repo requires Node `24.x` (`.nvmrc` = `24.22.3`), so every pnpm command printed an unsupported-engine warning. `pnpm install` did not need `--config.engine-strict=false` because pnpm's default is not engine-strict.

Evidence logs are in `D:\Arbio-Station\orchestration\logs\S4-*.log`. The machine-readable branch matrix is `D:\Arbio-Station\orchestration\reports\branch-matrix.json`. No source files were modified; final `git status` was clean apart from the already-detached HEAD state.

## 1. Command results

| Command | Result | Root cause / evidence |
|---|---|---|
| `pnpm install` | **PASS** (exit 0) | Installed 330 packages in 9.2 s; lockfile up to date; `prepare` set `core.hooksPath=.githooks`. Warning only: wanted Node `24.x`, current `v22.23.2`. pnpm also reported `Ignored build scripts: protobufjs@7.6.6` because only `esbuild` is in `onlyBuiltDependencies`. Log: `S4-install.log`. |
| `pnpm build` | **PASS** (exit 0) | Built `packages/tickets`, `packages/api-client`, `apps/api`. Important scope limitation: root build does **not** build web or voice (`package.json:11`). Log: `S4-build.log`. |
| `pnpm --filter @arbio-station/web build` | **PASS** (diagnostic) | Vite production build passed; warning: main JS chunk 972.53 kB minified. Log: `S4-build-web.log`. |
| `pnpm --filter @arbio-station/voice build` | **PASS** (diagnostic) | Typecheck, Vite console build and esbuild server bundle passed; warnings about large opentok chunk and `use client` directives. Log: `S4-build-voice.log`. |
| `pnpm typecheck` | **PASS** (exit 0) | All five workspace projects passed `tsc --noEmit` even on Node 22. Log: `S4-typecheck.log`. |
| `pnpm lint` | **PASS, but partially meaningless** | Biome passed for `packages/tickets` (137 files), `packages/api-client` (11), `apps/api` (76). However `apps/voice/package.json` and `apps/web/package.json` define lint as `echo "voice/web: no linter configured"`, so the pass does not lint those two large apps. Log: `S4-lint.log`. |
| `pnpm test` | **FAIL** (exit 1) | Root run: tickets passed 265/265 and api-client passed 5/5, but `apps/api` had 12 failed files / 4 failed tests / 48 skipped because many PGlite setup hooks exceeded Vitest's 10 s hook timeout. Examples: `apps/api/test/health.test.ts:6-7`, `apps/api/test/station.test.ts:44-45`, `apps/api/test/review-fixes.test.ts:59-62`. The shared path is `createTestApp` / `createStationApp` (`apps/api/test/helpers/app.ts:34-35`, `apps/api/test/helpers/station.ts:53-54`) → `createTestDatabase` (`apps/api/src/db/client.ts:82-85`). The recursive run stopped at API and did not reach voice/web. Log: `S4-test.log`. |
| `pnpm --filter @arbio-station/api exec vitest run test/health.test.ts` | **PASS** (diagnostic) | The same API health test passed alone in 4.73 s. This supports resource contention/parallel PGlite startup rather than a domain assertion failure. Log: `S4-test-api-health-isolated.log`. |
| `pnpm --filter @arbio-station/api exec vitest run --maxWorkers=1` | **PASS** (diagnostic) | All API tests passed sequentially: 21 files, 151/151 tests, 188.77 s. Log: `S4-test-api-maxworkers1.log`. |
| `pnpm --filter @arbio-station/api exec vitest run --maxWorkers=4` | **FAIL** (diagnostic) | 20/21 files passed, but `apps/api/test/review-fixes.test.ts:59` still hit the 10 s hook timeout in demo station setup; 148 passed, 3 skipped. Even moderate parallelism makes PGlite setup unreliable on this Windows/Node 22 machine. Log: `S4-test-api-maxworkers4.log`. |
| `pnpm --filter @arbio-station/web test` | **PASS** (diagnostic) | 22 files, 125/125 tests. Log: `S4-test-web.log`. |
| `pnpm --filter @arbio-station/voice test` | **FAIL** (exit 1) | 45/47 files passed; 450/453 tests passed. Three failures: (1) `apps/voice/packages/core/src/store.test.ts:42` expects mode `0o600`, but Windows reports `0o666` even though `apps/voice/packages/core/src/persistence.ts:116-118` writes and chmods `0o600`; (2)(3) `apps/voice/packages/providers/src/__tests__/voice-context.test.ts:970` and `:1350` use `new CloseEvent`, but Node 22 has no global `CloseEvent` (`typeof CloseEvent === undefined` verified). `CloseEvent` was added as a Node global in v23, so these two are consistent with running below the required Node 24. Log: `S4-test-voice.log`. |
| `pnpm e2e:local` | **FAIL on Windows** (exit 1) | Primary error: `Error: spawn pnpm ENOENT` from `scripts/e2e-local.ts:40-43`; the second child spawn at `scripts/e2e-local.ts:69-73` has the same Windows problem. Node is spawning literal `pnpm` without `shell: true`/`pnpm.cmd`. Log: `S4-e2e-local.log`. |
| Manual equivalent of `e2e:local` + `pnpm e2e` | **PASS** (diagnostic) | I manually booted the API on `:8788` with `DEMO_MODE=true`, fresh dummy secrets, in-memory PGlite and a 0600 credentials file outside the repo, then ran `pnpm e2e`. Every step passed: health, credential read, password+TOTP login, demo reset, guest link, signed S04 intake, ticket tree, incident escalation, correct inbox card, decision, guest status change, and 22 SSE event notices. Log: `S4-e2e-manual.log`. |

### Test-health conclusion

- The tickets core, API client, API, web typecheck/build/tests and production builds are fundamentally runnable.
- The root verification command is **not currently trustworthy on this Windows checkout**: default parallel API tests are flaky/failing because each test file creates and migrates a fresh in-memory PGlite instance; sequential execution is green but takes ~3.1 minutes for API alone.
- Two voice test failures are explained by Node 22 vs the required Node 24 (`CloseEvent`); the remaining voice failure is a Windows POSIX-mode assumption.
- The central demo e2e scenario itself is green, but the convenient `pnpm e2e:local` wrapper is broken on Windows.

## 2. How to run the stack today

Documented ports are confirmed in `docs/specs/INTEGRATION.md` §5:

| Component | Command | Port | Startup result in this survey |
|---|---|---:|---|
| Case/API server | `pnpm dev:api` | 8787 | **Started**. Health returned `{"status":"ok","demoMode":false}` when supplied with three distinct dummy 32+ byte secrets. Database: in-memory PGlite. |
| Voice server | `pnpm dev:voice` | 3001 | **Started**. `/api/health` returned 200. It correctly reported all live providers unconfigured without `GOOGLE_API_KEY` / `GRADIUM_API_KEY` / Vonage credentials, and logged `tickets: Arbio API is the system of record` when `ARBIO_API_URL` + the shared intake secret were present. |
| Guest + staff web app | `pnpm dev:web` | 5174 | **Started**. `/` returned HTTP 200. |
| Bipo operator console | `pnpm --filter @arbio-station/voice dev:web` | 5173 | **Started** when run separately. Root `pnpm dev:voice` only runs `dev:server`; it does not start this console even though INTEGRATION.md lists port 5173. |

All four processes were stopped after the survey; no listeners remained on 8787, 8788, 3001, 5173 or 5174.

### Required env vars

API (`apps/api/.env`, loaded by `apps/api/package.json` script `dev`):

- Required even in development: `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `INTAKE_WEBHOOK_SECRET`, each distinct and at least 32 bytes.
- Useful/expected: `PORT=8787`, `DEMO_MODE=true` for the demo/e2e path, `BETTER_AUTH_URL=http://localhost:8787`, `ALLOWED_ORIGINS=http://localhost:5173,http://localhost:5174`.
- Optional persistence/production: `PGLITE_DIR` **or** `DATABASE_URL` (production requires `DATABASE_URL`, HTTPS `BETTER_AUTH_URL`, explicit `ALLOWED_ORIGINS`).
- `DEMO_CREDENTIALS_FILE` is only for `DEMO_MODE=true` local e2e/demo use.

Voice (`apps/voice/.env.local`; note the root `.env.example` incorrectly says `apps/voice/.env` on line 2):

- Integration mode: `ARBIO_API_URL=http://localhost:8787` and the same `INTAKE_WEBHOOK_SECRET` as the API.
- `WEB_ORIGIN=http://localhost:5174` for the integrated guest app; Bipo's own console remains on 5173.
- Live voice is optional but degraded without `GOOGLE_API_KEY`; transcription/translation needs `GRADIUM_API_KEY`; public-web concierge needs `TAVILY_API_KEY`; Vonage needs its application ID/private key.

Web:

- `VITE_API_URL=http://localhost:8787`; otherwise `apps/web/src/clients/api/config.ts:2-3` silently defaults to that same local URL.

### Startup behavior observed

- Without env secrets, `pnpm dev:api` printed the expected Zod fail-fast errors (`BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `INTAKE_WEBHOOK_SECRET` required). However `tsx watch` itself stayed alive as a watcher after the child failure; I had to stop the process manually. Log: `S4-dev-api-noenv.log`.
- With env supplied, API startup logged `api listening` on port 8787. It also printed `Zen.shouldBlockRequest() was called without a context`; the README already says `pnpm dev` under tsx is not protected by Aikido Zen. Production `pnpm start`/Docker preload Zen instead. Log: `S4-dev-api.log`.
- No properly configured process crashed during the smoke run.

### e2e today

- Intended path: `pnpm e2e:local` boots an API on 8788 with demo mode, random secrets and a temporary credentials file, runs `scripts/e2e.ts`, then stops it (`scripts/e2e-local.ts:1-6`).
- On Windows this wrapper currently fails before boot because of the `spawn pnpm ENOENT` described above.
- Manual workaround proven here: start the API separately on 8788 with `DEMO_MODE=true` and `DEMO_CREDENTIALS_FILE`, then run `pnpm e2e` with `E2E_API_URL`, `INTAKE_WEBHOOK_SECRET`, and `E2E_CREDENTIALS_FILE`. That full scenario passed.

## 3. Broken or incomplete features found, with evidence

1. **Windows `pnpm e2e:local` is broken.** `scripts/e2e-local.ts:40-43` and `:69-73` call `spawn('pnpm', …)`; Windows cannot resolve the pnpm shim that way, producing `spawn pnpm ENOENT`. The underlying e2e scenario passes when booted manually, so this is a wrapper/platform bug, not a demo-story failure.

2. **Root `pnpm test` is unreliable because API tests time out under parallel PGlite setup.** The immediate failure lines are test hooks such as `apps/api/test/health.test.ts:6-7` and `apps/api/test/review-fixes.test.ts:59-62`; the shared underlying cost is `createTestDatabase()` at `apps/api/src/db/client.ts:82-85`. Sequential API tests all pass, while even `--maxWorkers=4` leaves one timeout. This is test infrastructure fragility, but it means the main gate is red.

3. **Guest ticket identity/targeting is structurally broken.** `GuestView` has no `ticketId` field (`packages/tickets/src/guest-view/project.ts:14-23`), and `GET /guest/status` returns those views unchanged (`apps/api/src/station/station.ts:326-339`). The web app then fabricates positional ids like `gv-0` (`apps/web/src/clients/api/guestMap.test.ts:12-21` demonstrates the mapping behavior) and has unsafe fallbacks: `apps/web/src/clients/api/tickets.ts:35-38` falls back to `views[0]` when the expected case is missing, and `:64` uses `views.at(-1)` after creation. This is exactly the class of bug where a guest can be shown or act upon an unrelated ticket when ids are absent/stale. The passing e2e does not exercise a guest answering a ticket-specific question, so it does not catch this.

4. **Most guest-app services are still mocks.** `apps/web/src/clients/index.ts:11-15` says only tickets use the case API when a token exists; `requests`, `notices`, `history`, `device`, `upload`, and `notifications` remain mock implementations. Some are labelled Demo in the UI, which is good, but they are not live operational features.

5. **Voice is degraded without provider credentials.** The voice server starts and bridges to the central API, but `/api/health` reported voice, supervisor, transcription, translation and Vonage all `unconfigured` without provider keys. This is explicit and honest, not a crash; real audio cannot be validated in a clean checkout without secrets.

6. **Voice/web lint gates are no-ops.** `apps/voice` prints `voice: no linter configured`; `apps/web` prints `web: no linter configured`. Therefore root `pnpm lint` does not actually check two of the largest changed areas.

7. **API dev server is not Aikido-protected.** This is documented, but the startup warning is visible (`Zen.shouldBlockRequest() was called without a context`). Do not treat `pnpm dev:api` as evidence that production Zen instrumentation works; production uses the preloader in `apps/api/package.json`/`Dockerfile`.

8. **The no-env API failure is correct but not process-clean under `tsx watch`.** The app fails fast with the right missing-variable errors, yet the watcher remains running. Operational scripts that expect the command to exit nonzero on bad config can hang.

## 4. Branch matrix

Fetched with `git fetch origin --prune` (exit 0) before measurement. `origin/HEAD` is a symbolic ref to `origin/main` and is not counted as a branch row. In the table, **ahead** means commits on the branch not reachable from `origin/integration`; **behind** means commits on `origin/integration` not reachable from the branch. Full parents, merge bases, diff stats, changed files and unique commit subjects are in `branch-matrix.json`.

| Branch | HEAD | ahead/behind | Last commit date | Last commit subject | Top-level paths in unique diff | Verdict |
|---|---:|---:|---|---|---|---|
| `origin/UI_for_users` | `acd83a9` | 0/83 | 2026-11-28 | fix(guest): reach live Gemini voice through the dev proxy | — | incorporated — ancestor of integration; original guest application is now `apps/web` |
| `origin/development` | `0d94793` | 1/125 | 2026-11-28 | Add tasks.md | `tasks.md` | placeholder — one unique commit adds only `tasks.md` |
| `origin/feat/voice-to-ticket` | `f146619` | 2/120 | 2026-11-28 | feat(concierge): add location-aware Tavily fast search, page extract, companion cards, and stay actions | `apps`, `package.json`, `packages`, `pnpm-lock.yaml`, `tests` | incorporated semantically — two commits are still ahead by SHA, but same-subject reapplications `1e66648` and `bcf9851` are in integration under `apps/voice` |
| `origin/features` | `b9adbde` | 1/125 | 2026-11-28 | Add tasks.md | `tasks.md` | placeholder — one unique commit adds only `tasks.md` |
| `origin/hardware` | `b681deb` | 1/125 | 2026-11-28 | Add tasks.md | `tasks.md` | placeholder — one unique commit adds only `tasks.md` |
| `origin/integration` | `c3401bf` | 0/0 | 2026-11-28 | chore: lock @tavily/core for apps/voice (declared but missing from the lockfile) | — | base — candidate canonical integration branch |
| `origin/lane-api-int` | `22f354e` | 0/19 | 2026-11-28 | feat(e2e): pnpm e2e / e2e:local demo storyline smoke test, Dockerfile, root .env.example | — | incorporated — ancestor of integration; API lane merged |
| `origin/lane-ui-int` | `98e4764` | 0/19 | 2026-11-28 | feat(web): staff inbox, ticket tree, buildings, demo bar and guest link under /staff | — | incorporated — ancestor of integration; UI lane merged |
| `origin/lane-voice-int` | `5e5042c` | 0/20 | 2026-11-28 | feat(voice): intake via api-client, reservation linking, status read-back, code guard | — | incorporated — ancestor of integration; voice lane merged |
| `origin/main` | `70d2ad6` | 0/119 | 2026-11-28 | Untrack .DS_Store | — | incorporated — ancestor of integration; dataset/initial setup only, not a product branch |
| `origin/ticket-system` | `a42e680` | 1/71 | 2026-11-28 | fix(api): review findings: demo path, audit stream, guest links, moves, learning, dedupe | `SECURITY.md`, `apps`, `packages` | incorporated semantically — one commit is still ahead by SHA, but same-subject reapplication `a272335` is in integration |
| `origin/ticketing` | `d044771` | 1/125 | 2026-11-28 | Add tasks.md | `tasks.md` | placeholder — one unique commit adds only `tasks.md` |
| `origin/voice` | `c42ed99` | 0/124 | 2026-11-28 | Add graphify knowledge graph of the architecture | — | incorporated — ancestor of integration; original Gemini Live/Bipo voice stack preserved under `apps/voice` |

### Semantic note on the two apparently ahead source branches

- `origin/ticket-system` has one unique SHA (`a42e680`), but integration contains the same commit message, author date and nearly identical file/stat patch as `a272335` (recommitted during integration). I found no evidence of unincorporated unique work.
- `origin/feat/voice-to-ticket` has two unique SHAs (`1ef290b`, `f146619`), but integration contains same-subject reapplications `1e66648` and `bcf9851`, relocated under `apps/voice`; the missing lockfile part was then fixed by integration HEAD `c3401bf`. I found no evidence of unincorporated unique work.
- Therefore the ahead counts are important for mechanical merge status, but they do **not** mean these branches contain missing semantic work.

### Placeholder branch `tasks.md` contents

`origin/development`:

```md
# Development — Tasks

## To Do
- [ ] Set up dev environment
- [ ] Configure build tooling
- [ ] Set up CI / linting
- [ ] Write contribution guidelines

## In Progress

## Done
```

`origin/features`:

```md
# Features — Tasks

Feature backlog and tracking.

## To Do
- [ ] List planned features
- [ ] Prioritize feature roadmap
- [ ] Define acceptance criteria per feature

## In Progress

## Done
```

`origin/hardware`:

```md
# Hardware — Tasks

## To Do
- [ ] Inventory hardware components
- [ ] Set up interfaces (GPIO / serial / USB)
- [ ] Sensor / peripheral integration
- [ ] Power management

## In Progress

## Done
```

`origin/ticketing`:

```md
# Ticketing — Tasks

## To Do
- [ ] Design ticket data model
- [ ] Ticket creation / purchase flow
- [ ] Ticket validation
- [ ] Receipt / QR generation

## In Progress

## Done
```

## 5. Root configuration audit and tooling gaps

### Present and working/partially working

- **Root `.env.example` exists** and documents the API secrets, web URL, voice bridge and e2e variables (`.env.example:11-46`).
- **API typed env validation exists and is strong.** `apps/api/src/env.ts:34-63` defines a Zod schema; `apps/api/src/env.ts:98-147` applies production requirements, mutual exclusion of `DATABASE_URL`/`PGLITE_DIR`, distinct secrets and demo-credential restrictions. Startup calls it before opening the runtime (`apps/api/src/index.ts:21-23`).
- **Dockerfile exists** for the API only: Node 24, pnpm 10.30.3, production dependencies, non-root `node` user and Aikido preload (`Dockerfile:1-40`). I did not build the image in this survey.
- **`pnpm-workspace.yaml`** covers `apps/*` and `packages/*`; `onlyBuiltDependencies` allows only esbuild (`pnpm-workspace.yaml:1-6`).
- **Pre-commit hook exists** and runs `pnpm check` after enforcing exact Node `.nvmrc` (`.githooks/pre-commit:11-17`). On this Node 22 machine the hook would stop before running tests, correctly enforcing the documented runtime.
- **`SECURITY.md` is substantial**, covering data classification, guest-token scope, prompt injection, code redaction, HMAC intake, append-only/hash-chained audit, mandatory TOTP, privilege escalation, CSRF/origin handling and demo isolation.

### Gaps against R-007 (`.env.example`, typed config validation, startup fail-fast)

- **R-007 is only partial.** API validation is strong, but there is no monorepo-wide typed config contract.
- Voice config is hand-rolled rather than Zod/typed schema. It validates some fields (`HOST`, `PORT`, origins, model names) in `apps/voice/apps/server/src/config.ts:59-88` and `:188-217`, but `bridgeConfigFromEnv` accepts any non-empty `ARBIO_API_URL` and `INTAKE_WEBHOOK_SECRET` without URL/length validation (`apps/voice/apps/server/src/arbio/bridge.ts:139-143`).
- Web has no validation: `VITE_API_URL` is read with a silent fallback (`apps/web/src/clients/api/config.ts:2-3`).
- Root `.env.example` is stale for voice providers: `OPENAI_API_KEY`, `ELEVENLABS_API_KEY`, and `ANTHROPIC_API_KEY` appear only there, while the actual voice config uses `GOOGLE_API_KEY`, `GRADIUM_API_KEY`, `TAVILY_API_KEY`, Vonage and System One variables.
- Root `.env.example:2` says `apps/voice/.env`, but the voice dev script actually loads `.env.local` (`apps/voice/package.json` `dev:server`).
- The fail-fast API process itself is correct, but `tsx watch` remains alive after the child reports invalid env, which weakens automation semantics.

### Gaps against R-010 (root lint/typecheck/unit/integration/e2e/evals)

- Present root commands: `build`, `typecheck`, `lint`, `test`, `check`, `e2e`, `e2e:local` (`package.json:11-20`).
- Missing explicit root commands for **unit**, **integration**, **contract**, and **evals**. `test` mixes unit and integration suites per package.
- Root `build` excludes web and voice even though both have production build scripts. Both diagnostic builds pass, so including them is feasible.
- Root `lint` is green while performing no lint at all for web/voice.
- Root `test` currently fails in a clean Windows/Node 22 survey environment and is resource-sensitive even before voice/web are reached.
- `e2e:local` is not cross-platform on Windows.
- No eval command exists at all.

### CI / branch protection / deployment gaps

- No CI configuration found: no `.github`, `.gitlab-ci.yml`, `.circleci`, `azure-pipelines.yml`, `Jenkinsfile`, `render.yaml`, or `fly.toml`.
- Therefore none of the passing/failing checks currently protect `integration`; R-003/O-006 cannot be satisfied from the repo as-is.
- The Dockerfile is not exercised by CI. No deployment environment, migration pipeline, rollback pipeline, secret scanning, dependency audit, or eval-smoke pipeline exists in the checkout.

## 6. Bottom line

`origin/integration` is much healthier than the branch sprawl suggests: install, typecheck, core builds, web/voice production builds, web tests, sequential API tests, manual demo e2e, and all four local dev servers can run. The branch matrix also shows no obvious semantic work missing from the historical source branches; only placeholder branches are truly unique.

The current blockers to using `integration` as a protected canonical branch are operational rather than conceptual: no CI, an incomplete/no-op verification matrix, fragile parallel API tests, a Windows-broken e2e wrapper, incomplete env contract coverage, and the guest ticket identity/fallback defect.
