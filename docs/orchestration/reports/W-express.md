# W-express — API HTTP shell: Hono → Express 5

Agent: Devin (W-express). Worktree `D:\Arbio-Station\.wt\w-express`, branch `rb/w-express`, base `f765b94`.
Node 22.23.2, pnpm 10.30.3. Not pushed.

## 0. Status

Done. Both commits went through the normal pre-commit hook (`pnpm check` for every workspace). No `--no-verify`.

| Commit | What |
|---|---|
| `2805fc3` feat(api): run the HTTP shell on Express 5 instead of Hono | all code, tests, deps (62 files, +2052/−747) |
| `e39c3c3` docs(api): describe the Express shell and its in-process test server | `apps/api/README.md` |

**Why only 2 commits.** The brief asked for small steps. A Hono→Express swap cannot be split into commits that each compile and pass the hook without hand-made intermediate files. I started making those, the user rejected that step, so I stopped and committed the tested final state.

## 1. Test results

| | Before (Hono, `f765b94`) | After (Express, `e39c3c3`) |
|---|---|---|
| `apps/api` vitest (`--hookTimeout=120000`) | 22 files, **158 passed** | 23 files, **167 passed** |
| `pnpm --filter @arbio-station/api typecheck` | clean | clean |
| `biome check` (apps/api) | clean | 105 files, clean |
| Repo-wide `pnpm check` (pre-commit) | — | green: tickets 265, contracts 47, api-client 5, web 125, voice 453, api 167 |

**New tests (+9):**
- `v1-routes.test.ts`: +5. Default deny per audience; staff↔guest credential isolation; Idempotency-Key required on mutations; `/v1/auth/*` = Better Auth; `insufficient_scope` through an injected `scopesFor`.
- `http-kit.test.ts` (new): 4. SSE replay via `Last-Event-ID` and `?cursor=`; bad cursor → 400; zod → 400 problem+json with `body.`/`params.` paths and no values; page envelope.

**Every existing assertion is kept.** Only the setup around them changed:
- `t.app.request(...)` became `t.request(...)`. The small Hono apps in `hmac`/`guest-token` became small Express apps.
- The "no Content-Length" body-limit case now really streams a chunked body (`streamedBody()`).
- The Zen stub uses `addExpressMiddleware`.
- `v1-routes`' 501 loop:
  - now sends the right credential per audience, because authorize now denies requests without one;
  - covers 120 of 126 operations. The 6 `/v1/auth/*` operations are now real Better Auth, not 501s, and have their own test.

**Timeouts in the demo-path tests (`review-fixes.test.ts`):** these replay hours of the demo. On this machine they go over the 20 s default `testTimeout`, and the untouched Hono baseline fails them too:
- I checked out `f765b94` in a temporary worktree (since removed) and ran the file alone. 3 tests timed out; S02 took 67 s.
- On Express the same file runs faster (S07: 13.7 s), but S02 still took about 21 s alone and the hook failed twice.
- Fix: that one `describe` now has `{ timeout: 120_000 }`. Assertions are unchanged.
- **W-tooling may want to raise `testTimeout` in `apps/api/vitest.config.ts` instead.**

**Runtime checks:**
- `pnpm dev:api` (PGlite, Zen off):
  - `/health` → 200 `{"status":"ok","demoMode":false}`.
  - `/v1/system/health` → **501** problem+json with `operationId: getHealth`. It is still a skeleton, as the brief says. Nobody has implemented it yet.
  - `/me` and `/v1/cases` → 401.
  - `POST /v1/auth/sign-in/email` with a bad password → 401 problem+json.
- Production path: `pnpm -r --filter contracts --filter tickets --filter api build`, then `pnpm --filter @arbio-station/api start` with `AIKIDO_BLOCK=true`:
  - it boots and serves requests;
  - with `AIKIDO_DEBUG` on, Zen logs `express@5.3.0 is supported!`.

**Header diff against Hono:** a throwaway test (deleted) recorded status, headers and body for 13 representative requests on both stacks, then compared them. Results:
- Every status and body is the same. The one difference is intended: `POST /v1/cases/:id/claim` without a session was 501, now 401 (see §4).
- Every security, CORS, Vary and no-store header is byte-identical.
- Differences that remain: `Content-Type` gains `; charset=utf-8`, plus transport framing (`Content-Length` / `Transfer-Encoding`).

## 2. Files changed (all in `apps/api` + `pnpm-lock.yaml`)

**Dependencies:**
- Added `express@5.3.0` (published 2026-10-09) and dev `@types/express@5.0.6` (2025-12-01). Both are the versions `apps/voice` already locks.
- Removed `hono` and `@hono/node-server` from `apps/api`. They stay in the lockfile only through other packages.
- No supertest. The tests use `app.listen(0)` plus `fetch`.

**Shell:**
- `src/app.ts` — `createApp(deps): Express`.
  - New `AppDeps.authorization?: { scopesFor?, verifyService? }`.
  - `AppDeps.extend` now receives the Express app.
  - `RouteKit` guards are Express `RequestHandler`s.
- `src/index.ts` — Zen import is still line 1, then `addExpressMiddleware, setUser`, then `app.listen`.
- `src/errors.ts`:
  - Express error handler (4-arity) and `notFoundHandler`. Both are path-aware: under `/v1` they answer problem+json, legacy paths keep `{error}`.
  - New `ProblemError(type, status, detail)` for v1 code.
  - When headers were already sent (SSE): log redacted and end. Express' default handler would print the stack.
- `src/context.ts` — request state moved from Hono `c.var` to typed `res.locals` (`Express.Locals` augmentation): `requestId, staff, staffActor, guestActor, rawBody, operation, principal, authorizer`. `staffActorOf(res)` and `guestActorOf(res)`.

**`src/http/` — new shared helpers for route modules:**

| File | What it provides |
|---|---|
| `request.ts` | `requestPath` (full path, independent of mount), `headerOf`, `queryOf` (first value per key, like Hono), `paramOf` |
| `body.ts` | `rawBodyOf`, `jsonBodyOf` (400 on invalid JSON), `lenientJsonBodyOf` |
| `validate.ts` | `parseBody`, `parseQuery`, `parseParams`: zod → 400 `validation_failed` with `body.x` / `query.x` / `params.x` paths |
| `idempotency.ts` | `requiresIdempotencyKey(op)`, `idempotencyKeyOf`, `requireIdempotencyKeyOf` (400 `idempotency_key_required`), middleware |
| `page.ts` | `pageQueryOf` (limit 1–200, default 50), `sendPage` |
| `sse.ts` | `openSse(res)` writer, `resumeCursorOf` (`Last-Event-ID` wins over `?cursor=`; bad cursor → 400 `cursor_invalid`), `streamFrames(req, res, { replay, subscribe })` |
| `handle.ts` | `handle(fn, status)`: parse → service → JSON, rejections forwarded |
| `headers.ts` | `onHeaders(res, fn)`: Express' stand-in for Hono's "after `await next()`" |
| `index.ts` | barrel |

Notes on `streamFrames`:
- It subscribes first, replays, flushes what arrived meanwhile, then goes live.
- It dedupes by frame id and sends a `: ping` keep-alive every 15 s.
- Wire format is the ADR 0005 frame: `id`, `event`, `data: {id, type, occurredAt, data}`.

Note on `page.ts`: the envelope is `{data, nextCursor}`, as the contract and ADR 0005 define it. The brief said `{data, meta}`, but the contract wins.

**Security and auth:**
- `security/{headers,origin,body-limit,client-ip,rate-limit,hmac,zen}.ts` ported to Express.
- `auth/staff.ts`:
  - `staffIdentityOf(req, res, auth)` uses `fromNodeHeaders`.
  - New `authenticateStaff`; `staffDenial` exported.
  - `requireStaff` and `requireStaffRole`.
- `auth/guest-token.ts`: new `guestBearerOf` and `authenticateGuest`; `requireGuest`, `assertOwnReservation(res, id)`, `ownReservationParam`.
- `auth/routes.ts`:
  - `betterAuthHandler(auth, clientIp, path, 'legacy'|'v1')` is built on **`toNodeHandler` from `better-auth/node`**.
  - It keeps the token stripping and the error normalisation: legacy `{error}`, or problem+json under v1.
  - `authRoutes()` mounts the same 6-route allowlist; every other `/auth/*` path → 404.

**Routes:**
- `v1/kit.ts`: `op()` now authorizes and checks the Idempotency-Key (see §3). Also `v1Router()` (case-sensitive, strict routing) and `operationOf(res)`. `notImplemented` is unchanged.
- `v1/authorize.ts` (new): `createAuthorizer`, `Principal`, `ScopesFor`, `ServiceVerifier`, `PASS_THROUGH_SCOPES_FOR`.
- `v1/router.ts`: installs the authorizer, then mounts the 14 module routers.
- The 14 module `routes.ts` files are `(deps) => Router`. The registrations are unchanged; the 501 skeletons stay.
- `platform/routes.ts`: the 6 `/v1/auth/*` operations are now `op(id)` followed by Better Auth.
- Legacy routers ported with the same behaviour: `audit/routes.ts`, `stream/routes.ts`, `station/{routes,guest-routes,demo-routes}.ts`.

**Tests:**
- `test/helpers/http.ts` (new): `serve(app)`, which runs `app.listen(0)` on 127.0.0.1 and returns `{ request, close }` (fetch, no redirects). Also `streamedBody()`.
- `test/helpers/{app,station}.ts`: `TestApp` now has `app: Express` and `request`, and `close()` also stops the server.
- `v1-routes.test.ts`: the "every openapi operation is registered" check now **walks Express' router stack** (`app.router.stack`, joining `layer.rawPath` mount paths with `route.path`/`route.methods`).

I did not touch any `service.ts`, `index.ts` module interface, `db/`, `store/`, `data/`, `packages/*`, `apps/web` or `apps/voice` file.

## 3. Middleware mapping (Hono → Express, same order)

| # | Hono | Express |
|---|---|---|
| 1 | `requestContext`: id; after `next()` set `X-Request-Id` and log | same id rules → `res.locals.requestId`; header set in `onHeaders`; one access-log line on `finish`/`close` (path without query) |
| 2 | `secureHeaders({...})` | `securityHeaders()`: the exact header set Hono produced (13 headers incl. its defaults), set in `onHeaders` so they override handler values; `X-Powered-By` removed and `app.disable('x-powered-by')` |
| 3 | `noStore()` after `next()` | `onHeaders`: `Cache-Control: no-store` unless already set (SSE keeps `no-cache`) |
| 4 | `originGuard` | same logic; it throws `ApiError`, so the 403 carries no CORS headers |
| 5 | `hono/cors` | `corsPolicy`: re-implements Hono's semantics. ACAO only for allowlisted origins; ACAC and Expose always; every OPTIONS → 204 with Max-Age, Methods, Headers and `Vary: Origin, Access-Control-Request-Headers`; other requests get `Vary: Origin` |
| 6 | `hono/body-limit` (counts lazily while the handler reads) | `requestSizeLimit`: declared Content-Length over the limit → 413 at once; otherwise counts the stream (chunked too) while reading **once**. Exact text → `rawBodyOf(req)` (HMAC); `req.body` = parsed JSON / raw text (Better Auth, Zen) |
| 7 | `rateLimit` on `/auth/sign-in/*`, `/auth/two-factor/*`, `/auth/*`, `/guest/*`, `/intake/guest-token`, `/v1/auth/*`, `/v1/guest/*` | same buckets via `app.use(prefix, …)`; OPTIONS skipped |
| 8 | `identifyForZen` + `addHonoMiddleware(app)` | `identifyForZen` (guest JWT or staff session → `setUser({id})`, opaque ids) + `zen.addExpressMiddleware(app)`; Zen also instruments every Express handler itself |
| 9 | `app.route('/auth', …)` (fetch forward) | `app.use('/auth', authRoutes)` → `toNodeHandler`; Better Auth always sees `/auth<path>`; `x-arbio-client-ip` overwritten with our resolved IP |
| 10 | `requireStaff` / `requireStaffRole` / `requireGuest` / `requireWebhookSignature` | same guards as `RequestHandler`s; same mount points (`/me`, `/guest-links`, `/stream`, `/audit`, station paths, `/intake`, `/guest`, `/demo`) |
| 11 | `streamSSE` | `openSse(res)`: same frames (`ready`, `event` with `id: streamId:seq`, `heartbeat`) and the same `text/event-stream`, `no-cache`, `keep-alive` headers; client disconnect detected via `res 'close'` |
| 12 | `app.onError` / `app.notFound` | `notFoundHandler` + `createErrorHandler` registered **last** (after `extend`) |
| — | — | `app.set('etag', false)` (an ETag means a case version in /v1); case-sensitive + strict routing (Hono's defaults) |

## 4. Behaviour changes (all deliberate)

**1. `/v1` default deny.** `op()` now runs `authorize(operation)` before the handler. Calls without the right credential now get 401/403 problem+json with `operationId`; before, they got 501:

| Audience | Requirement without a valid credential → result |
|---|---|
| staff | a 2FA-verified session, else 401 `unauthenticated` / 403 `mfa_required` / `mfa_setup_required` / `not_staff` (the `x-mfa-required: false` 2FA bootstrap steps are left to Better Auth) |
| guest | a guest bearer, else 401 `guest_token_invalid` / `guest_token_expired` |
| participant | a guest bearer, a staff session or a service credential, else 401 `unauthenticated` |
| intake / service | `deps.authorization.verifyService`, else 401 `signature_missing` |

- Then every `x-required-scopes` entry must be in `scopesFor(principal)`, else 403 `insufficient_scope`.
- The default `scopesFor` is **pass-through**: an admitted principal holds every scope. W3a plugs in the real matrix via `AppDeps.authorization.scopesFor`.
- **Intake ops are refused for everyone today:** the intakeHmac v1 verifier (`X-Arbio-Key-Id` + signature over ts, method, path+query, body hash) is not written. This fails closed.
- On success, `res.locals.principal` is set, plus `staffActor` or `guestActor`.

**2. Idempotency-Key.** Every non-GET operation without `idempotency: 'none'` now needs an `Idempotency-Key` matching `IdempotencyKeySchema`, else 400 `idempotency_key_required`. This checks presence and format only; replay storage is for the module owners.

**3. `/v1/auth/*` works.**
- It runs the same Better Auth instance and cookies as `/auth/*`, with problem+json errors.
- Body limit is `authBytes`; rate limits as before.
- Non-allowlisted paths get the /v1 404.
- `/v1/intake/*` gets the intake body limit (256 KB).

**4. Body read eagerly.**
- An oversized body is refused with 413 before auth and rate-limit checks. Before, it failed only when a handler read it, so an unauthenticated oversize request used to get 401 instead of 413.
- An invalid-JSON body to Better Auth is passed through as raw text, as before.

**5. Small differences:**
- `Content-Type` is `application/json; charset=utf-8` (also for problem+json).
- `/stream`, `/audit`, `/tickets`, `/learning` … guards now also cover the bare and sub paths: `/stream/x` → 401 instead of 404.
- Rate limiting and the session client IP use the real socket address. Tests now get `127.0.0.1` instead of `unknown`. Production behaviour is the same as with `@hono/node-server`.
- The access-log `path` is the raw path (Hono's was URI-decoded).

**6. Unchanged:**
- Legacy `/stream` still has **no Last-Event-ID replay**: the bus is in-process and holds no history. The v1 streams get replay through `streamFrames`, but they are still 501 skeletons.
- `/v1/system/health` is still a 501 skeleton (platform owner).

## 5. For the manager / other workstreams

**W3a (policy):**
- Pass `authorization: { scopesFor }` to `createApp`. The signature is `(Principal) => Scope[] | Promise<Scope[]>`.
- `authorize` in `v1/authorize.ts` is the single hook; route modules should not re-check scopes.

**W3b (intake) and W4 (voice):** the v1 HMAC verifier plugs in as `authorization.verifyService(req, operation) → clientId | null`, and throws a 401 `ProblemError` for a bad signature. Until it exists, every `/v1/intake/*` call is 401.

**Route implementers:**
- Keep `op('<id>')` first and replace `notImplemented` with `handle(...)`.
- Parse with `parseBody`, `parseQuery` and `parseParams`, using the contract schemas.
- Read `staffActorOf(res)` / `guestActorOf(res)` / `res.locals.principal`.
- Lists use `pageQueryOf` + `sendPage`; streams use `streamFrames`.
- `requireIdempotencyKeyOf(req)` returns the key.

**W-tooling:**
- Consider `testTimeout` ≥ 60 s for `apps/api`. The demo replays are CPU-bound, and the hook runs every workspace in parallel.
- `docs/specs/*` still mention Hono. They are historical, so I left them.

**Merge conflict risk.** Other workstreams editing these files will conflict with this branch:
- `security/*`
- `auth/{staff,guest-token,routes}.ts`
- `errors.ts`
- `context.ts`
- `station/*routes.ts`
- `stream/routes.ts`
- `audit/routes.ts`
