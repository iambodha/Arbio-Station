# @arbio-station/api

HTTP API for Arbio Station: the tickets core (`packages/tickets`) on Postgres, with staff
login (mandatory TOTP 2FA), guest links, signed intake webhooks, a hash-chained audit trail,
live updates over SSE and demo controls. Express 5 + TypeScript, Drizzle ORM, PGlite for dev and
tests (no Docker), Postgres via `DATABASE_URL` in production.

Shapes the frontend and voice teams use: [`packages/tickets/CONTRACT.md`](../../packages/tickets/CONTRACT.md).
Security model: [`SECURITY.md`](../../SECURITY.md).

## Setup

```sh
nvm use                     # Node 24 (repo root .nvmrc)
corepack enable             # pnpm 10.30.3 (packageManager)
pnpm install                # at the repo root
cd apps/api
cp .env.example .env        # then fill in three secrets:
openssl rand -base64 32     # BETTER_AUTH_SECRET, GUEST_TOKEN_SECRET, INTAKE_WEBHOOK_SECRET (one each)
```

Run the demo (in-memory database, demo staff accounts with TOTP printed to stdout once):

```sh
DEMO_MODE=true pnpm dev     # http://localhost:8787
```

Run against Postgres (production: managed Postgres in an EU region):

```sh
DATABASE_URL=postgres://owner@…/arbio?sslmode=require pnpm db:migrate   # as the schema owner
pnpm build                  # at the repo root: compiles packages/tickets and apps/api to dist/
DATABASE_URL=postgres://arbio_api@…/arbio?sslmode=require pnpm start    # as a member of arbio_app
pnpm seed                   # provisions staff accounts (TOTP enrolled), prints credentials once
```

`pnpm start` runs the compiled app on plain Node with Aikido Zen preloaded
(`node --require @aikidosec/firewall/instrument dist/index.js`): the app is native ESM, so Zen
only protects it when preloaded, and never under `tsx`. `pnpm dev` (tsx, TypeScript sources via
the `source` export condition) is for development only and is not protected by Zen.

Tests: `pnpm test` (in-process `app.listen(0)` + fetch, PGlite, real Better Auth, real data pack).
`pnpm check` = typecheck + Biome + tests; the repo's pre-commit hook runs it.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | `development` | `production` enables Secure cookies, TLS to Postgres, Better Auth's own limiter |
| `PORT` | `8787` | |
| `DATABASE_URL` | unset | `postgres://…`; unset → PGlite |
| `PGLITE_DIR` | unset | persistent PGlite directory for dev; unset → in-memory |
| `BETTER_AUTH_SECRET` | required | ≥ 32 bytes; session signing |
| `GUEST_TOKEN_SECRET` | required | ≥ 32 bytes; guest links (jose HS256) |
| `INTAKE_WEBHOOK_SECRET` | required | ≥ 32 bytes; HMAC for `/intake/*` |
| `BETTER_AUTH_URL` | `http://localhost:8787` | public base URL (https in production) |
| `ALLOWED_ORIGINS` | dev: `http://localhost:5173,http://localhost:5174,http://localhost:3000`; production: none | browser origins (staff UI, guest app), exact match; required in production |
| `AIKIDO_BLOCK` | `false` | Aikido Zen blocking mode (set in the real process environment) |
| `AIKIDO_TOKEN` | unset | Zen cloud features (rate limits, reporting) |
| `DEMO_MODE` | `false` | demo controls, a separate in-memory demo station at the snapshot, demo staff |
| `TRUST_PROXY` | `false` | behind one reverse proxy: client IP = last `X-Forwarded-For` hop |
| `LOG_LEVEL` | `info` | `debug \| info \| warn \| error` |
| `ARBIO_DATA_DIR` | `../../arbio_data/data` | Arbio's data pack (read-only) |
| `DEMO_CREDENTIALS_FILE` | unset | `DEMO_MODE` only (refused otherwise and in production): also write the demo staff credentials as JSON (mode 0600) to this path at boot, for `pnpm e2e` |

## Endpoints

Auth column: **staff** = signed-in and 2FA-verified (`requireStaff`); **lead** = staff with
role lead; **guest** = `Authorization: Bearer <guest token>`; **signed** = HMAC webhook.
Errors are always `{ error: { code, message, issues? } }` (no stack traces, no input values).

| Method + path | Auth | What |
|---|---|---|
| `GET /health` | public | liveness: `{ status: 'ok', demoMode: boolean }` |
| `POST /auth/sign-in/email` | public (5/min) | password step; enrolled users get a TOTP challenge, not a session |
| `POST /auth/two-factor/verify-totp` | challenge cookie | TOTP step → the only 2FA-verified session |
| `POST /auth/two-factor/enable`, `/get-totp-uri` | session | TOTP enrolment |
| `GET /auth/get-session`, `POST /auth/sign-out` | session | |
| `GET /me` | staff | the actor: staffId, team, roles |
| `GET /inbox` | staff | decision cards for my team and role, most urgent first |
| `POST /decisions` | staff | `{ cardId, outcome, optionId?, edits?, reason? }` or `{ decisions: [...] }` (several cards) → per-card results (200 / 207 / 422) |
| `GET /queue` | staff | my team's queue (tickets owned by or waiting for my team) |
| `GET /approvals` | staff | "waiting for approval" (read table): my team's cards; a lead sees all |
| `POST /tickets/:id/actions/:actionId/execute` | staff | a person executes an approved `human_only` action (`{ result? }`) |
| `GET /learning` | lead | acceptance stats, rule and autonomy suggestions, policy versions |
| `POST /learning/rules/:id/approve`, `/reject` | lead | decide a rule suggestion (`{ reason }`; approved = new policy version) |
| `POST /learning/autonomy/:id/dismiss`, `POST /learning/promote` | lead | dismiss, or promote an action type to `safe_auto` (`{ actionType, reason }`; never for code, unlock, refund, cancellation, flat changes, owner contact) |
| `GET /tickets/:id` | staff | incident, case or subticket with `children[]` and `nextActor` |
| `POST /tickets/:id/claim` | staff | owning team only (a lead may take over) |
| `POST /tickets/:id/release` | staff | `{ reason }`; assignee or lead |
| `POST /tickets/:id/handover` | staff | `{ toTeam, toAssignee?, reason }` → pending until accepted |
| `POST /tickets/:id/accept`, `/decline` | staff | receiving team (or named person, or a lead); decline needs `{ reason }` |
| `POST /tickets/:id/escalate` | staff | open or join the building incident (HOW_WE_WORK §11.2) |
| `GET /buildings`, `GET /buildings/:id` | staff | building views: units, occupancy now and 7 nights, free units, open tickets, who acts next |
| `POST /guest-links` | Guest Communication or lead | `{ reservationId }` → `{ token, expiresAt }` (check-out + 24 h) |
| `GET /stream` | staff | SSE: `{ streamId, seq, type, occurredAt }` notices after each projection; heartbeat |
| `GET /audit/tickets/:id`, `/audit/buildings/:id` | staff | audit trail (who, session, MFA, approving human, event type, when) |
| `GET /audit/people/:staffId` | staff | own trail; others' for leads and seniors |
| `GET /audit/chain[?position=&hash=]` | staff | verify the hash chain (optionally against an exported head) |
| `POST /intake/guest-case` | signed | extraction → open or update a case, assess priority, record proposals |
| `POST /intake/intent` | signed | voice/chat bot intent → facts + a proposal |
| `POST /intake/external-event` | signed | technician note, email, device event, partner update, new booking, cancellation |
| `POST /intake/guest-token` | signed (20/min) | voice server: `{ reservationId, verification: 'web_guest_token' \| 'phone_booking_ref_confirmed', conversationId? }` → 201 `{ token, expiresAt }`; at most 1 h, only from check-in − 1 day to check-out + 24 h; audited (see below) |
| `GET /guest/status` | guest | own guest views (templates only) + `backupCodeReady` |
| `POST /guest/intents` | guest | `{ intentId, kind, ticketId?, details? }`; reservation from the token |
| `POST /guest/backup-code` | guest | the backup code a person approved; booking window only; refused when sources disagree |
| `POST /demo/reset` | lead, `DEMO_MODE` | fresh demo station at Sat 28 Nov 10:00 (Berlin) |
| `POST /demo/advance` | lead, `DEMO_MODE` | `{ until }`: play situations.json up to that time through the station's intake handlers (the same schemas and handlers as `/intake/*`, without HTTP and HMAC) |

Intake is idempotent per `extractionId` / `intentId` / `eventId`: a repeat answers 200 with
`duplicate: true`. New input answers 202 `{ ticketId, duplicate: false, proposalIds }`.

### Voice guest tokens (`POST /intake/guest-token`)

The voice server (apps/voice, holder of `INTAKE_WEBHOOK_SECRET`) verifies a conversation
(INTEGRATION.md §4: the guest app passed its own guest token, or a phone caller confirmed the
booking reference) and then asks for a guest token to read `/guest/status` back. Narrow on
purpose: strict body (only the two verification kinds; `phone_match_unconfirmed` and any extra
key → 400), the token lives at most one hour, only around the stay, and it has exactly the
guest scope (own status, intents, backup code on screen only). Every issue writes an
insert-only `intake_log` receipt (kind `guest_token`: reservation, verification kind, link id,
conversation id, expiry; never the token) and one log line without the token.

### Demo staff and `pnpm e2e`

With `DEMO_MODE=true` and an in-memory database the API provisions demo staff (one member per
team, every lead and senior) with random passwords and TOTP secrets and prints them once to
stdout. With `DEMO_CREDENTIALS_FILE=<path>` it also writes them as JSON (0600). TOTP secrets
stay random (Better Auth generates and encrypts them); the file is what makes e2e reproducible.

```sh
pnpm e2e:local     # boots the API on :8788 (DEMO_MODE, fresh random secrets), runs e2e, stops it
# or against an API you started yourself (DEMO_MODE=true DEMO_CREDENTIALS_FILE=... pnpm dev:api):
INTAKE_WEBHOOK_SECRET=... E2E_API_URL=http://localhost:8787 \
  E2E_CREDENTIALS_FILE=apps/api/.env.demo-credentials.json pnpm e2e
```

The e2e (scripts/e2e.ts, via `@arbio-station/api-client`) proves INTEGRATION.md §6: demo reset
(lead, 2FA) → guest link → signed S04 guest case → ticket tree → escalate to the building
incident → a card in the right team's inbox → that team's member confirms → guest status
changed → SSE `event` notices arrived. PASS/FAIL per step, exit 1 on failure.

### Deploy

`docker build -t arbio-api .` at the repo root (Node 24, pnpm, compiles tickets + api, prod
dependencies only, user `node`, `node --require @aikidosec/firewall/instrument dist/index.js`).
Set `NODE_ENV=production`, `DATABASE_URL`, `BETTER_AUTH_URL` (https), `ALLOWED_ORIGINS` and the
three secrets; run `pnpm db:migrate` as the schema owner first.

### Signing a webhook

```
x-arbio-timestamp: <unix seconds>                  (±300 s)
x-arbio-signature: sha256=<hex HMAC-SHA256(INTAKE_WEBHOOK_SECRET, timestamp + "." + rawBody)>
```

The exact raw body is verified (constant time), and a signature is accepted once (replay
cache). Body limit 256 KB.

## How it fits together

```
signed webhook / guest app / staff ──> Station (one write lock)
   CaseService + LearningService + rule planner (packages/tickets)
   ──> PostgresEventStore (events: append-only, hash-chained)
   ──> projector ──> ticket_tree, team_queue, approvals_waiting, building_view, audit_trail
   ──> /stream notices (after the projection)
```

- **Proposals, not actions:** intake records proposals; people decide on cards; approved
  `one_tap` actions then run as the system; executed moves and extensions become occupancy
  changes that re-assess priority (like new bookings and cancellations); only
  `safe_auto` actions run automatically (as the system).
- **Learning:** every decision is observed on the `policy` stream; approved rules are applied
  as versioned config on the next request.
- **Time:** a ticker runs `tick` (escalations, handover and shift-end prompts, guest updates)
  every minute. In demo mode business time is a simulated clock that only `/demo/advance` moves.
- **Demo mode** runs the station on its own in-memory database: production events are never
  touched, and `/demo/reset` swaps in a fresh station (the append-only table is never edited).
- **Intake log** (`intake_log`, insert-only): idempotency receipts only. Occupancy and
  cleaning-plan changes are events on the `station` stream (hash-chained) and are replayed
  from there after a restart, together with guest links and guest-app intents.

Tables: `events`, `personal_data`, `ticket_tree`, `team_queue`, `approvals_waiting`,
`building_view`, `audit_trail`, `projection_checkpoints`, `intake_log`, Better Auth tables.
Migrations in `drizzle/` (`pnpm db:generate` after schema changes; `0001` holds the
append-only trigger and GRANTs).

## Limits (by design for now)

One API process: the write lock, SSE bus, webhook replay cache and rate limiter are in memory.
Scaling out needs shared versions (e.g. Postgres advisory locks, LISTEN/NOTIFY, a shared
cache). Jobs created by actions live in the in-memory job plan. See CONTRACT.md open questions.
