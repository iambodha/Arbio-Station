# Brief W-express — Port the API HTTP shell from Hono to Express (match Arbio's stack)

Worktree: `D:\Arbio-Station\.wt\w-express`, branch `rb/w-express` (from `rebuild` AFTER W0-contracts is merged).
Commit in small steps. Do NOT push.

## Why
Arbio's publicly stated backend is "React + Express backend with TypeScript, PostgreSQL" (see
`D:\Arbio-Station\orchestration\reports\S6-arbio-stack.md`). The user decided the one API must run on Express.

## Read first
- `D:\Arbio-Station\orchestration\reports\S1-core.md` §2.1 (every route, middleware order, auth, SSE, demo)
- `D:\Arbio-Station\orchestration\reports\W0-contracts.md` + `docs/api/openapi.yaml` + `docs/adr/0005-api-conventions.md`
- `docs/architecture/ownership.md` (module folders under `apps/api/src/*` — do not change their service logic)

## Do
1. Replace Hono with **Express 5** (`express@5`, `@types/express`) in `apps/api` only. Keep the exact behaviour:
   middleware order (request id/log → security headers → no-store → origin allowlist + CORS → body limit (raw body
   preserved for HMAC verification) → rate limits → Aikido Zen (`@aikidosec/firewall` supports Express — keep it loading
   first as today, and call its Express integration e.g. `Zen.addExpressMiddleware`/`setUser` where appropriate)),
   Better Auth handler mounting (use `toNodeHandler` from `better-auth/node`) with the same 6-route allowlist + 404 for others,
   staff session/TOTP guard, guest JWT guard, HMAC intake guard, SSE (`/stream` and the new v1 event streams) with
   `Last-Event-ID` replay, problem+json error handler, demo routes, and every legacy route plus every `/v1` route
   (skeleton 501s stay 501s — other agents fill them).
2. Route modules: each `apps/api/src/<module>/routes.ts` exports an Express `Router` factory `(deps) => Router`.
   Keep handlers thin: parse with the zod contracts from `@arbio-station/contracts`, call the module service, map result.
   Provide a tiny shared helper (`apps/api/src/http/`) for: zod validation → 400 problem+json, `Idempotency-Key`
   requirement on mutations, async error forwarding, cursor/`{data, meta}` envelope, SSE writer.
3. Tests: convert the API test helpers from `app.request()` (Hono) to `supertest` (or an in-process fetch against
   `app.listen(0)`), keeping ALL existing assertions. Run with `--hookTimeout=120000`. The "every openapi operation is
   registered" test must walk Express's router stack instead of Hono's.
4. Remove `hono`/`@hono/*` from `apps/api` deps when nothing imports them. Do NOT touch `packages/*` domain logic or
   `apps/web` / `apps/voice` (voice server is already Express).
5. `pnpm --filter @arbio-station/api typecheck test` green; `pnpm dev:api` boots and `/health` + `/v1/system/health` respond.

## Concurrency
While you port, W1/W2/W3a/W0b work in parallel. They will NOT touch `apps/api/src/**/routes.ts`, `app.ts`, `v1/**`,
`test/helpers/**` — those are yours. You must NOT touch their service files (`apps/api/src/<module>/service.ts`,
`index.ts`, other non-routes files, `packages/tickets`, `packages/contracts`, `apps/api/src/db|store|data`). Also own and
finish W0's open items that live in your files: mount/proxy Better Auth so `/v1/auth/*` works (keep `/auth/*` legacy),
and add the single `authorize(operation)` hook point inside `op()` (a pass-through that reads `x-required-scopes` and
calls an injectable `scopesFor` — W3a provides the real matrix; default deny for staff ops without a session).

## Report → `D:\Arbio-Station\orchestration\reports\W-express.md`
Files changed, middleware mapping table (Hono → Express), test results (counts before/after), anything behaviour-changing.
