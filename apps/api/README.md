# @arbio-station/api

HTTP API for Arbio Station, the one system of record: the tickets core (`packages/tickets`) on
an event store, staff login with mandatory TOTP 2FA, guest links, signed intake from the voice
server, conversations and attachments, a hash-chained audit trail, live updates over SSE and
outbound notifications. Hono + TypeScript, Drizzle ORM, **PGlite on disk** for dev, Postgres
via `DATABASE_URL` in production.

The v1 surface is frozen in [`docs/product/CONTRACTS.md`](../../docs/product/CONTRACTS.md) and
typed in [`packages/api-client/src/contracts.ts`](../../packages/api-client/src/contracts.ts).
Security model: [`SECURITY.md`](../../SECURITY.md).

There is **no demo mode**: no seeded tickets, no demo users, no simulated clock. A fresh
database has zero tickets; the API refuses to start when `DEMO_MODE` is set.

## Setup

```sh
nvm use && pnpm install                 # repo root (Node 24.22.3, pnpm 10.30.3)
cd apps/api && cp .env.example .env     # fill in the four secrets (openssl rand -base64 32 each)
pnpm dev                                # http://localhost:8787, PGlite at apps/api/.data/pglite
```

### Create staff (no credentials are ever printed)

```sh
pnpm --filter @arbio-station/api staff:create -- --email lena@arbio.com --name "Lena Hartmann" --team guest_comm_de_at [--role lead|senior]
pnpm --filter @arbio-station/api staff:reset  -- --email lena@arbio.com
# compiled (containers):  node dist/scripts/staff.js create --email … --name … --team …
```

Both print **only** the one-time enrolment link `${PUBLIC_BASE_URL}/ops/enroll/<token>` (24 h,
stored as a sha256). The person opens it, sets a password (≥ 12 chars), scans the TOTP QR and
confirms one code: that consumes the link and returns a 2FA-verified session. `staff:reset`
disables the old password, TOTP and sessions and issues a new link.

While the API runs, the CLI asks it over a signed local request (`POST /admin/staff/*`, HMAC
with a key derived from `BETTER_AUTH_SECRET`), so a PGlite directory is never opened by two
processes; when the API is down it opens the database itself. `--api-url` /
`STAFF_ADMIN_API_URL` override the default `http://127.0.0.1:$PORT`.

### Production

```sh
DATABASE_URL=postgres://owner@…/arbio?sslmode=require node dist/scripts/migrate.js  # schema owner
NODE_ENV=production DATABASE_URL=postgres://arbio_api@… node --require @aikidosec/firewall/instrument dist/index.js
```

Tests: `pnpm test` (in-process `app.request`, in-memory PGlite, real Better Auth, the real
data pack, a recording notifier and an in-memory blob store). `pnpm check` = typecheck + Biome
+ tests (the pre-commit hook runs the repo-wide check).

## Environment

Empty values count as unset.

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | `development` | `production`: Secure cookies, TLS to Postgres, stricter checks |
| `PORT` | `8787` | |
| `DATABASE_URL` | unset | Postgres; required in production |
| `PGLITE_DIR` | `.data/pglite` (in apps/api) | PGlite on disk when `DATABASE_URL` is unset |
| `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `INTAKE_WEBHOOK_SECRET` | required | ≥ 32 bytes each, all different |
| `VOICE_GRANT_SECRET` | unset (required in production) | ≥ 32 bytes; signs operator join grants; without it `/conversations/:id/join` answers 503 |
| `PUBLIC_BASE_URL` | `http://localhost:4000` (required, https, in production) | origin of guest links, enrolment links, e-mail links |
| `BETTER_AUTH_URL` | `http://localhost:$PORT` | public URL of the API; may carry the proxy prefix (`https://host/api`) |
| `ALLOWED_ORIGINS` | dev: `:4000, :5173, :5174, :5175` on localhost | browser origins; required in production |
| `ATTACHMENTS_DIR` | `.data/attachments` (in apps/api) | `BlobStore` on local disk |
| `SMTP_URL`, `SMTP_FROM` | unset | e-mail via `@arbio-station/notify` (`notifierFromEnv`); unset → attempts recorded as not sent |
| `STAFF_ALERT_EMAILS` | unset | comma list for urgent-ticket and handover alerts |
| `TRUST_PROXY` | `false` | client IP from the last `X-Forwarded-For` hop |
| `AIKIDO_BLOCK`, `AIKIDO_TOKEN` | unset | Aikido Zen (set in the real process environment) |
| `LOG_LEVEL` | `info` | |
| `ARBIO_DATA_DIR` | `../../arbio_data/data` | the PMS adapter's JSON files (read-only) |
| `GOOGLE_API_KEY` | unset | turns on the Gemini ticket planner (`llm:<model>`); unset → rules only |
| `GEMINI_PLANNER_MODEL` | `gemini-3.5-flash` | model of the ticket planner |

## Endpoints

Auth: **staff** = 2FA-verified session; **lead** = staff with role lead; **guest** =
`Authorization: Bearer <guest token>`; **signed** = HMAC (`x-arbio-timestamp`,
`x-arbio-signature`). Errors: `{ error: { code, message, issues? } }`.

| Method + path | Auth | What |
|---|---|---|
| `GET /health` | public | `{ status: 'ok' }` |
| `/auth/*` (sign-in, verify-totp, enable, get-totp-uri, get-session, sign-out) | public/session | Better Auth, allowlisted endpoints only |
| `GET /enrollment/:token`, `POST …/password`, `POST …/verify` | token | first-time enrolment (see above) |
| `POST /admin/staff/create`, `/reset` | signed (admin key) | the staff CLI |
| `GET /me` | staff | actor + `name`, `email` |
| `GET /staff/directory` | staff | provisioned staff + teams |
| `GET /reservations?q=&unitId=&activeOn=` | staff | PMS reservations (no contacts, no prices) |
| `GET /tickets?view=&status=&priority=&team=&assignee=&buildingId=&unitId=&reservationId=&q=&includeClosed=&sort=&dir=&cursor=&limit=` | staff | `TicketList` (root tickets) with `meta.viewCounts` |
| `POST /tickets` | staff | staff-created ticket (`201`, `200` on repeat `requestId`) |
| `GET /tickets/:id/detail` | staff | `TicketDetail`: timeline, conversations, attachments, evidence, guests, allowed commands/statuses |
| `GET /tickets/:id` | staff | ticket tree (unchanged) |
| `POST /tickets/:id/notes` | staff | internal note (redacted) |
| `POST /tickets/:id/status` | staff | `{ to, reason }`; `resolved_pending_guest_notice` = confirm the fix, `cancelled` = cancel, `in_progress` from resolved/closed = reopen; `409 INVALID_TRANSITION` (close guards in `issues`) |
| `POST /tickets/:id/attachments` | staff | raw JPEG/PNG/WebP/HEIC/PDF ≤ 10 MB, `x-file-name` → `201 Attachment` |
| `POST /tickets/:id/conversations` | staff | link a conversation |
| `POST /tickets/:id/claim`, `release`, `handover`, `accept`, `decline`, `escalate`, `actions/:actionId/execute` | staff | unchanged |
| `GET /inbox`, `POST /decisions`, `GET /queue`, `GET /approvals`, `GET /buildings[/:id]` | staff | cards carry `headline`, `why`, `basedOn[]`, `suggestedBy`, `optionLabels[]` (docs/product/AGENTIC_UX.md) |
| `GET /agent/summary` | staff | `{ autoHandledToday, waitingForYou, confirmedRate7d, proposals7d, learnedRules }` |
| `GET /agent/activity?limit=30` | staff | `{ items }`, newest first: auto_done, proposed, confirmed, changed, rejected, learned, opened; `text` is one plain sentence |
| `GET /learning`, `POST /learning/*` | lead | suggestions and autonomy suggestions carry a `plain` sentence |
| `GET /attachments/:id` | staff, or the guest of the ticket's reservation / the uploader | bytes, `private, no-store`, `nosniff` |
| `GET /conversations?active=&ticketId=`, `GET /conversations/:id` | staff | summaries; one conversation with all turns |
| `GET /conversations/:id/recording` | staff | `404` unless a recording exists (none in v1) |
| `POST /conversations/:id/join` | staff | `JoinGrant` (HS256, aud `voice-operator`, `sub`, `name`, `sid`, `cid`, ≤ 10 min); `409` when ended |
| `POST /guest-links` | Guest Communication or lead | `201 { token, url, expiresAt }`, url = `${PUBLIC_BASE_URL}/s/<rid>#t=<token>` |
| `GET /guest-links?reservationId=`, `POST /guest-links/:linkId/revoke` | staff (revoke: GC or lead) | list / revoke; a revoked token gets `401 TOKEN_REVOKED` everywhere |
| `GET /stream` | staff | SSE: `ready`, `event` (`StreamNotice` with `resource`, `ticketId`, `conversationId`), `heartbeat`, `reset`; `Last-Event-ID` replay (10 000 notices / 1 h); session re-checked every heartbeat |
| `GET /audit/*` | staff | audit trail and hash-chain verification |
| `POST /intake/guest-case` | signed | voice/chat case; `guestConfirmed: true` required, else `422 GUEST_CONFIRMATION_REQUIRED` |
| `POST /intake/intent`, `/external-event`, `/guest-token` | signed | unchanged (a bot's "it's fixed" is a fact, never a confirmation) |
| `POST /intake/conversations` | signed | `ConversationUpsert`: idempotent, turns append-only, auto-linked to tickets opened from it |
| `GET /guest/stay`, `/access`, `/guide` | guest | allowlisted stay view; own active door codes in their window; published guest FAQ |
| `GET /guest/tickets`, `/guest/tickets/:id` | guest | templates + real `ticketId`, question, history, own attachments |
| `GET /guest/status` | guest | kept for the voice server |
| `POST /guest/attachments`, `POST /guest/reports` | guest | photo upload (images ≤ 10 MB); report (`202`, `200` duplicate) |
| `POST /guest/intents`, `GET /guest/requests` | guest | requests and answers; their state |
| `GET /guest/notifications`, `POST /guest/notifications/read` | guest | in-app notices |
| `POST /guest/backup-code` | guest | unchanged gate |

## How it fits together

```
signed intake / guest app / staff ──> Station (one write lock)
   CaseService + LearningService + rule planner (packages/tickets)
   ──> PostgresEventStore (events: append-only, hash-chained)
   ──> reactor: guest status changes → GuestNotified (in app) + e-mail; urgent tickets and
       handovers → staff alerts; every attempt → NotificationAttempted (off the write lock)
   ──> projector ──> read tables ──> /stream notices (after the projection)
```

- **Ticket planner:** the rule planner (`rules@1`) always plans. With `GOOGLE_API_KEY`, the
  Gemini planner (`src/station/gemini-planner.ts`) then chooses one of the rule options per
  proposal and writes the plain headline/why (`suggestedBy: ai`). It cannot add steps, action
  types or amounts; output is Zod-validated and guard-checked; failures and timeouts (6 s) keep
  the rule proposal. The core still decides tiers, approvers, floors and consent. One `ai plan`
  info log line per call (model, trigger, category, outcome, ms; no guest data). Detector sweeps
  stay rules-only.
- **PMS adapter:** `createJsonPmsAdapter(ARBIO_DATA_DIR)` (`PmsAdapter` in packages/tickets).
  Guests get allowlisted views only (`src/product/stay.ts`, no-leak tests).
- **Durability:** events, the job plan (`JobPlanChanged`), occupancy changes, guest links and
  revocations, conversations and attachment metadata are in the database; bytes in the
  BlobStore. At boot the station replays them; the core rebuilds its dedupe maps from the store.
- **Time:** the wall clock; a ticker runs `tick` every minute.
- Product tables (migration `0004`): `staff_enrollment`, `guest_links`, `attachments`,
  `conversations`, `conversation_turns`, `conversation_tickets`, `ticket_meta`,
  `guest_notification_reads`.

## Limits

One API process: the write lock, SSE bus and replay window, webhook replay cache and rate
limiter are in memory. Reads replay every stream (fine for one team's volume).
