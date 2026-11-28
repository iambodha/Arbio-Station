# Lane C status: API infrastructure (`apps/api`)

Branch `lane-c`, based on `ticket-system` (step 0, `55eb55b`). Only `apps/api/**` and this file
changed. No new dependencies; only `apps/api/package.json` scripts changed.

Tests: **107 in `apps/api`** (15 files), plus the 109 unchanged `packages/tickets` tests.
`pnpm check` (typecheck + Biome + all tests) is green.

## Done

| # | Item | Where |
|---|---|---|
| 1 | Zod-parsed env, fails fast naming variables (never values) | `src/env.ts` |
| 2 | Drizzle schema, committed migrations, `drizzle.config.ts`, append-only `events` (trigger + GRANTs), `personal_data`, read tables, Better Auth tables, typed repositories | `src/db/schema.ts`, `drizzle/`, `src/db/read-models.ts`, `src/db/personal-data.ts` |
| 3 | DB factory: PGlite (in-memory or `PGLITE_DIR`) / postgres.js (`DATABASE_URL`), migrations applied programmatically | `src/db/client.ts` |
| 4 | `PostgresEventStore` implementing the frozen `EventStore` port, typed views for `CaseEvent` / `LearningEvent`, hash chain, `verifyChain`, `chainHead` | `src/store/*` |
| 5 | Staff auth: Better Auth email + password, **mandatory TOTP**, `requireStaff` → core `Actor`, seed script | `src/auth/better-auth.ts`, `staff.ts`, `routes.ts`, `provision.ts`, `src/scripts/seed.ts` |
| 6 | Guest tokens (jose HS256, one reservation, check-out + 24 h, `jti`), `requireGuest`, `assertOwnReservation` / `ownReservationParam` | `src/auth/guest-token.ts` |
| 7 | Webhook HMAC + timestamp + replay protection for `/intake/*` | `src/security/hmac.ts` |
| 8 | Hardening: Zen first import + Hono middleware, local rate limiter, strict CORS/origin allowlist, secure headers, body limits, typed errors without stacks, redacting JSON logger | `src/index.ts`, `src/app.ts`, `src/security/*`, `src/errors.ts`, `src/logging/*` |
| 9 | `GET /stream` (staff, SSE), in-process bus of id-only notices, heartbeat | `src/stream/*` |
| 10 | `createApp(deps)` with injected db, auth, bus, clock, env, logger; `GET /health`; marked TODO mount points + `extend` hook | `src/app.ts`, `src/bootstrap.ts` |
| + | Audit endpoints over `audit_trail` + chain verification endpoint, `GET /me` | `src/audit/routes.ts`, `src/app.ts` |

Routes that exist now: `GET /health`, `/auth/*` (allowlist below), `GET /me`, `GET /stream`,
`GET /audit/chain`, `GET /audit/tickets/:ticketId`, `GET /audit/buildings/:buildingId`,
`GET /audit/people/:staffId`. `/intake/*` and `/guest/*` are guarded but have no handlers yet.

## Not done (by design: needs lanes A/B, orchestrator wires it)

- Handlers for intake, inbox, decisions, tickets (claim/handover/accept/decline), buildings,
  guest status, demo controls. Mount points are marked `TODO(integration)` in `src/app.ts`.
- The projector that fills the read tables and `audit_trail` (repositories, `readAll` and
  checkpoints are ready).
- A guest-token issuing endpoint / link delivery (the service `deps.guestTokens.issue()` exists).
- README / SECURITY docs (Phase 4 docs belong to integration; the facts are below).

## Decisions and assumptions (with reasons)

### Mandatory 2FA: how it is enforced and why it cannot be bypassed
- Every Better Auth session row has `mfaVerified` (additional field, `input: false`). A
  `databaseHooks.session.create.before` hook sets it to `ctx.path === '/two-factor/verify-totp'`:
  true only for sessions created by a successful TOTP check (the sign-in challenge, or finishing
  enrolment, which replaces the pre-enrolment session). Every other creation path
  (password sign-in of a not-enrolled user, trusted-device sign-in, anything future) gives false.
- An `update.before` hook refuses any session update that touches `mfaVerified`; refreshes only
  move `expiresAt` (tested). `cookieCache` is off, so every request reads the row.
- `requireStaff` admits only `mfaVerified === true` **and** a provisioned account (valid
  `team` and `staffId`). Otherwise: 401 `UNAUTHENTICATED`, 403 `MFA_SETUP_REQUIRED` (not
  enrolled: only `/auth/two-factor/enable|get-totp-uri|verify-totp` work), 403 `MFA_REQUIRED`
  (a session that skipped TOTP, e.g. opened on a second device before enrolment), 403 `NOT_STAFF`.
- Enrolled users get no session from the password step at all (Better Auth's two-factor
  plugin): only a short-lived 2FA challenge cookie (5 attempts, 10 failures lock the account
  for 15 min).
- `trustDevice: true` is rejected (400 `TRUST_DEVICE_DISABLED`).
- Only these Better Auth endpoints are routed: `POST /auth/sign-in/email`, `POST /auth/sign-out`,
  `GET /auth/get-session`, `POST /auth/two-factor/enable`, `POST /auth/two-factor/get-totp-uri`,
  `POST /auth/two-factor/verify-totp`. Sign-up, update-user, change-email, 2FA disable, backup
  codes and email OTP answer 404. The app's auth instance also has sign-up disabled; the seed uses
  a separate server-side instance.
- `team`, `role` (member|lead), `senior`, `staffId` are `input: false` (sign-up with them throws
  "not allowed to be set"; tested) and written only by provisioning.
- Session tokens are stripped from JSON responses (they live only in httpOnly cookies). Better
  Auth errors are normalised to `{ error: { code, message } }`.
- Residual risk (documented, not solved): someone who knows the password of a not-yet-enrolled
  account could enrol their own authenticator. The seed therefore enrols TOTP at creation and
  hands the secret to the operator. Backup codes are not accepted for staff routes (TOTP only).

### Hash chain
- One global chain ordered by `events.position` (bigserial).
  `hash = sha256(prev_hash + canonicalJson(event))`, lowercase hex; genesis `prev_hash` = 64 zeros.
- `canonicalJson`: keys sorted (UTF-16 order) at every level, no whitespace, `undefined` members
  dropped; only plain JSON values (Date/NaN/bigint throw). The hashed object is exactly the
  Zod-parsed event stored in `payload`.
- Appends run in one transaction: `pg_advisory_xact_lock(0x41524249)`, stream version check
  (`expectedVersion`), read head hash, insert. `unique(stream_id, seq)` is the concurrency
  backstop (→ `CONCURRENCY_CONFLICT`), `unique(prev_hash)` forbids forks, `unique(hash)`.
- `verifyChain(db, { expectedHead? })` walks in position order and returns
  `{ ok: true, count, head }` or `{ ok: false, count, brokenAt, reason, detail }` with reason
  `prev_hash_mismatch` (deleted / inserted / reordered row), `hash_mismatch` (edited payload or
  hash), `column_mismatch` (edited audit column), `invalid_event`, `seq_gap`, `head_mismatch`.
- Limits: deleting only the newest rows, or a full re-chain by someone with write access, cannot
  be seen from the chain alone. Pass an anchor (`expectedHead`, e.g. a head exported daily; the
  endpoint takes `?position=&hash=`) to detect both (tested).
- `recorded_at` is metadata from the injected clock and is not hashed (the event is).

### GRANTs and trigger: PGlite vs Postgres
- Migration `0001_events_append_only.sql` creates role `arbio_app` (NOLOGIN) if possible and grants
  it `SELECT, INSERT` on `events` (+ sequence usage), `SELECT, INSERT` on `audit_trail`, and
  read/write on read tables, personal data and auth tables. No UPDATE/DELETE/TRUNCATE on events.
  If the migrating role cannot create roles, the grants are skipped with a NOTICE.
- Production: run migrations as the schema owner (`pnpm db:migrate` with an owner
  `DATABASE_URL`); the API connects with a login role that is a member of `arbio_app`
  (`CREATE ROLE arbio_api LOGIN PASSWORD '…' IN ROLE arbio_app`). The app never migrates
  Postgres itself (only PGlite).
- A trigger rejects UPDATE/DELETE (row) and TRUNCATE (statement) on `events` for everyone
  except whoever drops it (owner only).
- PGlite supports roles: tests `SET ROLE arbio_app` and get `permission denied` for
  UPDATE/DELETE/TRUNCATE while INSERT works. PGlite runs as a superuser, which bypasses grants, so
  in dev the trigger is the guard. Tests simulate an insider by dropping the trigger.

### Cookies and sessions
- Prefix `arbio`; `HttpOnly`, `SameSite=Strict`, `Path=/`; in production `Secure` and the
  `__Secure-` prefix (`useSecureCookies`), and `BETTER_AUTH_URL` must be https.
- Sessions last 12 h (one long shift), refreshed hourly while used.
- CSRF: Better Auth checks Origin on cookie requests; the API additionally rejects any request
  whose `Origin` is not in `ALLOWED_ORIGINS` (403 `ORIGIN_NOT_ALLOWED`, also preflights) and any
  cookie-carrying POST/PUT/PATCH/DELETE without an `Origin`.

### Rate limits (local, in memory, per client IP; work without an Aikido token)
| Path | Limit |
|---|---|
| `/auth/sign-in/*` | 5 / 60 s |
| `/auth/two-factor/*` | 10 / 60 s |
| `/auth/*` (all) | 60 / 60 s |
| `/guest/*` | 60 / 60 s |

429 `RATE_LIMITED` with `Retry-After`. Client IP = TCP peer; with `TRUST_PROXY=true` the last
`X-Forwarded-For` hop. Better Auth's own limiter (process-global) is on only in production as a
second layer; it receives the API's resolved IP via an internal header that clients cannot set.
Zen's cloud-configured limits apply on top when `AIKIDO_TOKEN` is set. One process = one limiter
(swap `RateLimiter` / `ReplayCache` for a shared store when scaling out).

### Other choices
- Request body limits: 64 KB default, 8 KB under `/auth/*`, 256 KB under `/intake/*` → 413.
- Security headers: CSP `default-src 'none'; frame-ancestors 'none'`, HSTS 2 years, `DENY`,
  `nosniff`, `no-referrer`, CORP same-site, COOP same-origin, `Cache-Control: no-store`,
  `X-Request-Id`.
- Errors: `{ error: { code, message } }`; validation errors add `issues[{ path, message }]`
  (never values); unknown errors → 500 `INTERNAL_ERROR` "Internal server error", logged redacted.
- Logger: one JSON line per entry; values under sensitive keys (password, secret, token, code,
  pin, wifi, otp, email, phone, cookie, authorization, signature, guest/first/last/full name, …)
  become `[REDACTED]`; strings are scanned for emails, phones, JWT/Bearer tokens and 4–8 digit
  codes. The access log has method, path (no query string), status, duration, request id.
  Free-text names cannot be detected: never log guest free text.
- Zen: `import '@aikidosec/firewall'` is line 1 of `src/index.ts`. `addHonoMiddleware` runs after an
  identify step that calls `setUser` with opaque ids only (`staff:<auth user id>`,
  `guest:<reservationId>`). Blocking mode: `AIKIDO_BLOCK=true` in the real process environment
  (Zen reads it at import time).
- Webhooks: replay cache keyed by the signature for the tolerance window; signature checked over
  the exact raw body before any JSON parsing.
- Guest tokens: `Authorization: Bearer` only (never in URLs); claims `sub` = reservation,
  `scope: 'guest'`, `aud: arbio-guest`, `iss: arbio-station`, `jti`; optional `isRevoked(jti)` hook
  for stolen links. No token for unknown reservations or after check-out + 24 h.
- Audit per person (`/audit/people/:staffId`): yourself, or a lead/senior (assumption: a person's
  full trail is HR-sensitive). Per ticket / building: any 2FA-verified staff.
- Demo emails are `<staffId>@arbio-demo.test`. Demo accounts: lena.hartmann, jonas.albrecht (lead),
  sophie.wendt, katharina.gruber (lead), stefan.huber, priya.menon, felix.brandt, nadia.rossi,
  senior.manager (senior). `DEMO_MODE=true` with an in-memory DB seeds them at boot and prints
  the credentials to stdout.
- `ReservationIdSchema` is not exported from `@arbio-station/tickets`, so `apps/api` keeps an
  identical local copy (`rsv-` + 12 hex). Exporting it from the core would remove the copy; not
  blocking, so no NEEDS file.

## Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `NODE_ENV` | no (development) | development \| test \| production |
| `PORT` | no (8787) | HTTP port |
| `DATABASE_URL` | production | postgres:// URL of managed Postgres (EU region); TLS required unless `sslmode` is in the URL. Unset → PGlite |
| `PGLITE_DIR` | no | persistent PGlite directory (dev); unset → in-memory |
| `BETTER_AUTH_SECRET` | yes, ≥ 32 bytes | Better Auth signing/encryption |
| `BETTER_AUTH_URL` | production (https) | public base URL; default `http://localhost:$PORT` |
| `GUEST_TOKEN_SECRET` | yes, ≥ 32 bytes | guest JWT HS256 key |
| `INTAKE_WEBHOOK_SECRET` | yes, ≥ 32 bytes | webhook HMAC key |
| `ALLOWED_ORIGINS` | production | comma-separated origins; dev default `http://localhost:5173,http://localhost:3000` |
| `AIKIDO_BLOCK` | no | Zen blocking mode (Zen reads it from the process env) |
| `AIKIDO_TOKEN` | no | Zen cloud (rate limits, user blocking) |
| `DEMO_MODE` | no | seed demo staff at boot when in-memory |
| `TRUST_PROXY` | no | client IP from the last X-Forwarded-For hop |
| `LOG_LEVEL` | no (info) | debug \| info \| warn \| error |
| `ARBIO_DATA_DIR` | no | data pack dir (default `<repo>/arbio_data/data`) |

The three secrets must differ. Template: `apps/api/.env.example` (scripts load `apps/api/.env`
if present). Scripts: `dev`, `start`, `seed [--reset]` (needs `DATABASE_URL` or `PGLITE_DIR`),
`db:generate`, `db:migrate`.

## What integration must know

**Building the app.** `createRuntime(env)` (`src/bootstrap.ts`) opens the DB (migrates PGlite),
loads the data pack and returns `deps`; `createApp(deps)` builds the Hono app. Tests:
`test/helpers/app.ts` `createTestApp()` (in-memory PGlite, random secrets) plus `provision()`,
`signInWithTotp()`, `jsonRequest()` (sets an allowed `Origin`).

**Mounting endpoints.** Either fill the `TODO(integration)` spots in `src/app.ts` or pass
`extend: (app, kit) => { … }`. Guards in `kit`:
- `kit.requireStaff` for staff routes (`app.get('/inbox', kit.requireStaff, handler)`);
  `requireStaffRole('lead')` from `src/auth/staff.ts` after it for lead-only routes.
- `/intake/*` is already behind the HMAC check: just add `app.post('/intake/guest-case', …)`;
  `c.get('rawBody')` is the signed body, `c.req.json()` still works.
- `/guest/*` is already behind `requireGuest`: add `app.get('/guest/status', …)`.
- Throw `new ApiError(status, code, message)` (`src/errors.ts`); Zod errors become 400 with
  issues automatically.

**Getting an Actor.** `staffActorOf(c)` → `{ source: 'staff', staffId, team, roles,
sessionId, mfaVerified: true }`; `guestActorOf(c)` → `{ source: 'guest', reservationId,
sessionId: jti }`; `assertOwnReservation(c, reservationId)` (403 otherwise) or the
`ownReservationParam('reservationId')` middleware. Pass the actor to core commands; the core's
`auditOf(actor)` fills `sessionId` / `mfaVerified` in the event envelope.

**Event store.** `createCaseEventStore(db, opts)` (ticket streams, `EventStore<CaseEvent>`),
`createLearningEventStore(db, opts)` (`policy` stream), `createDomainEventStore(db, opts)` (all).
Hand the case store to `CaseService({ store, … })`. `opts.onAppended` is called after commit;
`readAll({ afterPosition, limit })` returns `{ position, event, recordedAt }` in chain order for
the projector.

**Publishing to /stream.** `createCaseEventStore(db, { onAppended: publishAppended(deps.bus) })`
publishes every committed event automatically. Manual: `deps.bus.publish({ streamId, seq, type,
occurredAt })` (strict: extra keys throw, so no payloads or personal data can leak). Clients get
`event: event` with that JSON (id `streamId:seq`), `event: ready` on connect and
`event: heartbeat` every 15 s.

**Read tables** (`src/db/read-models.ts`, all Zod-validated):
- `upsertTicketTreeRows`, `getTicketTreeRow`, `listTicketChildren`, `listTicketsByBuilding`,
  `deleteTicketTreeRow` (`TicketTreeRowSchema`: ticketId, streamId, kind, parentId, title,
  status, priority, owningTeam, assignee, dueAt, nextActor, buildingId, snapshot, updatedAt).
- `replaceTeamQueueEntries(db, ticketId, entries)`, `listTeamQueue(db, team)` (urgent first,
  then due time).
- `upsertApprovalWaiting(db, { card, streamId, updatedAt })`, `removeApprovalWaiting`,
  `listApprovalsWaiting(db, { teams?, kinds? })` → `DecisionCard[]` (role filtering for the
  inbox is the caller's job).
- `upsertBuildingView(db, BuildingView)`, `getBuildingView`, `listBuildingViews`.
- `auditRowFromEvent(position, event, { ticketId?, buildingId? })`, `insertAuditRows`
  (idempotent), `listAudit(db, { ticketId | actorId | buildingId | streamId, beforePosition,
  limit })`.
- `getCheckpoint(db, name)`, `setCheckpoint(db, name, position, at)`.
- Personal data (`src/db/personal-data.ts`): `putPersonalData` → `pd-…` id,
  `getPersonalData`, `listPersonalDataForReservation`, `erasePersonalDataForReservation`.
  Events and read tables carry the id only.

**Other helpers.** `signWebhook(secret, ts, body)` for callers of `/intake/*`;
`deps.guestTokens.issue(reservationId)` → `{ token, jti, expiresAt }`; `verifyChain` /
`chainHead` (`src/store/hash-chain.ts`); seed accounts via `provisionStaffAccounts` /
`demoStaffSpecs` (`src/auth/provision.ts`).
