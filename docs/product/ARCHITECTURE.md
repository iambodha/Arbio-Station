# Arbio Station v1: architecture and product decisions

Branch `myron_version`, cut from `integration` plus `origin/UI_for_workers` and `origin/rebuild`.
This document is the source of truth for every workstream. The audit it builds on is
`INTEGRATION_ANALYSIS.md` (repo root).

## 1. Product decisions (fixed)

1. **One system of record:** `apps/api` + `packages/tickets`.
   - The voice server keeps **no tickets**.
   - Guests and staff only ever see the API ticket id.
2. **No fake data.**
   - No mock clients, seeds, demo presets, demo bootstrap/replay, simulated clock, fake prices, fake payment, fake device panel or hard-coded codes.
   - The system starts with **zero tickets**.
   - `arbio_data/` stays as Arbio's reference data (their PMS stand-in), **server-side only**, behind the read-only PMS adapter (§4). No browser bundle may contain it.
3. **Hide what has no backend.** Payments, device panel, SMS/WhatsApp toggles, co-guests, roadmap and the staff copilot are hidden (not built), not faked. No "Demo" tags.
4. **Honest failures.** Errors show an error state. Nothing silently falls back to other data.
5. **Channels:** guest browser voice + chat (no phone line in v1); staff work in **one operator app**.
6. **Confirm before a ticket.** The voice/chat agent asks "Shall I send this to the Arbio team?" and only creates a ticket after the guest says yes. No keyword auto-tickets.
7. **Real time everywhere.** The API clock is the wall clock; timers, SLA and "overdue" use it.

## 2. Repo layout

```
apps/
  api/        Hono API: auth, tickets, guest, intake, conversations, attachments, SSE, notifications hook
  voice/      Voice server ONLY (Express + ws): Gemini Live, Gradium, tools, outbox → API
  guest/      Guest app (Vite/React), served at /
  ops/        Operator app (Vite/React), served at /ops
packages/
  tickets/         Event-sourced case core (pure) + the read-only PMS adapter interface + JSON adapter
  api-client/      Typed client for every API surface + the FROZEN contract types (contracts.ts)
  ui/              Design system: ark tokens, typography, fonts, theme store, shared components
  voice-protocol/  Zod schemas of the voice session protocol (REST + WebSocket frames)
  voice-client/    Browser voice runtime: socket client, session reducer, mic capture, playback, peers
  notify/          Outbound notification interface (SMTP implementation by the platform workstream)
arbio_data/        Arbio's reference data (read-only, server-side)
docs/product/      ARCHITECTURE.md, CONTRACTS.md, CONTRACT_REQUESTS.md, RUNBOOK.md
```

Removed in this version (Phase 2 deletes what is left):
- `apps/voice/apps/web` (Bipo console)
- `apps/voice/apps/mcp-server`
- `apps/voice/packages/v2t-tickets`
- `apps/voice/fixtures/arbio_data`
- `graphify-out/`
- all mock clients
- the demo routes

## 3. One origin

Browsers talk to exactly one origin. This fixes CORS, Origin and the localhost vs 127.0.0.1 problem.

| Path | Goes to | Notes |
|---|---|---|
| `/` | guest app | `/s/:reservationId` routes |
| `/ops/` | operator app | Vite `base: '/ops/'`, router basename `/ops` |
| `/api/*` | apps/api | prefix stripped: `/api/tickets` → API `/tickets` |
| `/voice/*` | apps/voice | prefix stripped: `/voice/api/sessions` → voice `/api/sessions`; WebSocket upgrade passes through |

- **Dev:** `pnpm dev` starts api :8787, voice :3001, guest :5174, ops :5175 and a reverse proxy on **http://localhost:4000** (platform workstream).
- **Production:** Caddy does the same routing with HTTPS (`docker-compose.yml`).
- Browser code uses relative bases (`/api`, `/voice`) by default. `VITE_API_URL` and `VITE_VOICE_URL` override them.

## 4. Data and the PMS adapter

- `packages/tickets/src/data` already has `ArbioDataSource` (resolveUnit with inheritance, reservations, locks, knowledge, people).
- In v1 it is the **read-only PMS adapter interface** (`PmsAdapter`), with one implementation, `createJsonPmsAdapter(dir)` over `arbio_data/data`. A real PMS (Hostaway, apaleo…) later implements the same interface.
- **Only apps/api reads it.** The voice server gets guest-scoped stay data **through the API** with the guest's token (`GET /guest/stay`, `/guest/guide`, `/guest/tickets`). It holds no copy of the data pack and reads no staff-scope data.
- The guest app gets everything from the API with its guest token.
- Access codes leave the API only through `GET /guest/access` (own codes, inside their validity window) and `POST /guest/backup-code` (gated). They are never sent to an LLM, a log or a transcript.

## 5. Persistence

| Store | Default | Production |
|---|---|---|
| Events, read models, auth, conversations, attachment metadata | PGlite **on disk** at `.data/pglite` (`PGLITE_DIR`) | Postgres (`DATABASE_URL`) |
| Attachment bytes | local disk `.data/attachments` (`ATTACHMENTS_DIR`) behind a `BlobStore` interface | same, or S3-compatible later |
| Voice intake outbox | `apps/voice/.data/outbox` (append-only JSONL) | same volume |
| Voice sessions | `apps/voice/.data/core/sessions` | same volume |

- The in-memory PGlite is for tests only.
- Core dedupe maps and the job plan are rebuilt from the event store at boot.

## 6. Identity and auth

| Who | How |
|---|---|
| Staff | Better Auth email + password + **mandatory TOTP**. Accounts are created only with `pnpm staff:create --email --name --team [--role lead]`, which prints a **one-time enrolment link** (`/ops/enroll/<token>`, 24 h). The link sets the password and shows the TOTP QR. Nothing is printed to logs, and there are no demo users. |
| Guest | Staff mint a guest link per reservation: `${PUBLIC_BASE_URL}/s/<reservationId>#t=<token>`. The token is in the **fragment**, so it never reaches server logs or referrers. It is an HS256 JWT bound to the reservation, valid until check-out + 24 h, **revocable** (link id checked against a revocation table). |
| Voice server → API | HMAC-signed intake (`INTAKE_WEBHOOK_SECRET`). |
| Guest voice session | `POST /voice/api/sessions` **requires** the guest token. The voice server validates it against the API (`GET /guest/stay`) and writes the reservation into the session record. |
| Operator in a voice session | Staff call `POST /api/conversations/:id/join` and get a ≤ 10 min grant signed with `VOICE_GRANT_SECRET` for that one session. The voice server exchanges it for an operator token scoped to that session. No operator token exists without a staff login. |

`DEMO_MODE` is gone. The API refuses to start in production without real secrets.

## 7. The operator app (decision)

There were three operator surfaces:
- the new worker UI (operations table + case workspace, mock-only);
- `/staff` (API-wired inbox, tree and buildings);
- the Bipo console (live voice sessions).

**Decision:** `apps/ops` combines them:
- the **worker UI's look and layout** (operations sheet, three-panel case workspace);
- **/staff's working API wiring** (session gate, decisions, claim, release, handover, escalate, guest link, buildings);
- the **console's live-session features** (live transcript, take over in direct or translated mode, hand back to the AI).

These pieces are dropped or reshaped:
- **Copilot panel:** hidden, since it has no backend in v1.
- **Evidence panel:** shows proposal `sources`, conversations and attachments.
- **Mock client and fixtures:** deleted.

Languages: EN + DE.

## 8. Voice pipeline (v1)

1. The guest opens Talk to Station (voice or chat). The session is bound to the reservation.
2. Gemini Live handles the conversation. Its tools read guest-scoped data from the API.
3. Everything sent to Gemini passes the code guard (no codes, no Wi-Fi password in tool results unless the guest asks for Wi-Fi; never door or backup codes).
4. When the agent has a reportable problem or request, it calls `propose_ticket`. The guest sees and hears the summary plus "Shall I send this to the Arbio team?"
5. On yes, `submit_ticket` writes to the **disk outbox**. The outbox POSTs `/intake/guest-case` (`guestConfirmed: true`) with retry and backoff. The tool returns immediately ("I'm sending it now"). When the API answers, the guest hears and sees the **real ticket id**.
6. The transcript and summary are pushed to `POST /intake/conversations`, linked to the ticket(s). Staff read them in the ticket detail.

## 9. Notifications

- `packages/notify` defines `Notifier` (SMTP by default).
- apps/api decides when to notify:
  - guest-facing status changes go to the guest's email from the PMS, when present;
  - new urgent tickets and handovers go to `STAFF_ALERT_EMAILS`.
- Every attempt is recorded as an event (`delivered` true or false with reason), so the timeline is honest.

## 10. Workstreams and ownership

| Agent | Owns (may edit) |
|---|---|
| A: Core + API | `packages/tickets`, `apps/api`, `packages/api-client` (implementation; contract changes go through the lead) |
| B: Voice | `apps/voice`, `packages/voice-protocol` |
| C: Ops | `apps/ops`; may ADD to `packages/voice-client` and `packages/ui` (additive only, never change existing exports) |
| D: Guest | `apps/guest`; may ADD to `packages/ui` and `packages/voice-client` (additive only) |
| E: Platform | root files, `scripts/`, `.github/`, `infra/`, Dockerfiles, `packages/notify`, `README.md`, `docs/product/RUNBOOK.md` |

Lead owns `packages/api-client/src/contracts.ts`, `docs/product/*` and merges. Contract changes: write to `docs/product/CONTRACT_REQUESTS.md` and tell the lead.
