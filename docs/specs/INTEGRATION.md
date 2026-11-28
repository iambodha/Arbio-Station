# INTEGRATION.md — single source of truth for the integration lanes

Branch: `integration` (from `ticket-system`). Date: 2026-11-28. Owner of this file: the
integrator (only the integrator edits it; lanes propose changes in their final report).

Contract details live in `packages/tickets/CONTRACT.md` (shapes), `apps/api/README.md`
(endpoints, env) and `SECURITY.md` (what may never leak). This file says how the three parts
connect and who owns what.

## 0. What is where (decisions made in step 0)

| Part | Source branch | Now at | Notes |
|---|---|---|---|
| Case core + API | `ticket-system` | `packages/tickets`, `apps/api` | unchanged |
| Guest UI ("UI for users") | `origin/UI_for_users` | `apps/web` (was `apps/guest`) | it is the **guest** app; there was no staff UI on that branch |
| Voice-to-ticket (Bipo) | `origin/feat/voice-to-ticket` | `apps/voice` (the whole Bipo monorepo, nested) | `apps/voice/apps/server` = voice server (:3001), `apps/voice/apps/web` = Bipo operator console (:5173), `apps/voice/apps/mcp-server`, `apps/voice/packages/*` |
| Typed client | new | `packages/api-client` | the only way web and voice talk to the API |

Decisions:

- **D1. Whole Bipo tree nested under `apps/voice/`.** UI and voice share history (base
  `c42ed99`) and one root `package.json`/tsconfig with path aliases; nesting kept every internal
  relative path working. History kept (merge commits, `git log --follow` works).
- **D2. Voice's own ticket store renamed** `packages/tickets` → `apps/voice/packages/v2t-tickets`
  (`@arbio-station/v2t-tickets`) to avoid clashing with the case core `@arbio-station/tickets`.
  It is the "direct ticket creation" that Lane Voice replaces; it may remain as a local draft
  store but **must not be the system of record**.
- **D3. Staff UI lives in `apps/web` under `/staff/*`**, built with the guest app's existing
  design system (`src/ui/*`, ark tokens, Tailwind v4, fonts). No new design language. Guest
  routes (`/`, `/s/:reservationId…`) stay as they are.
- **D4. The guest app still imports Bipo's browser audio/socket code** from
  `apps/voice/apps/web/src/{lib,media}` (read-only for Lane UI; Lane Voice owns it).
- **D5. Guest token travels in the guest link.** Staff issue it with `POST /guest-links`; the
  link/QR is `${WEB_ORIGIN}/s/<reservationId>?t=<token>`. The web app moves `t` into
  `sessionStorage['arbio.guestToken.<reservationId>']` and strips it from the URL. Without a token
  the guest app may stay on mocks (demo), labelled "Demo".
- **D6. Demo flag:** `GET /health` returns `{ status: 'ok', demoMode: boolean }` (Lane API adds
  `demoMode`). The demo bar shows only when `demoMode === true` **and** the signed-in staff
  member is a lead (the API refuses demo controls otherwise).
- **D7. Voice for phone callers is unverified until confirmed** (§3). Unverified callers may
  report problems (intents) but never get status details or codes read back.
- **D8. Workspace packages resolve to TypeScript sources** with the `source` export
  condition (`customConditions: ["source"]` in tsconfig; `resolve.conditions` in Vite/Vitest;
  `tsx --conditions=source`). `pnpm build` compiles tickets, api-client, api to `dist/`.
- **D9. Node 24** (`.nvmrc`), pnpm 10.30.3. The pre-commit hook runs `pnpm check`.

## 1. Folder ownership (lanes edit only their folders)

| Lane | Owns (may edit) | May read |
|---|---|---|
| **UI** | `apps/web/**` | everything; uses `packages/api-client` only |
| **Voice** | `apps/voice/**` (except `apps/voice/apps/web/src/{lib,media}` public exports used by `apps/web`: keep their signatures) | everything; uses `packages/api-client` only |
| **API** | `apps/api/**`, `packages/tickets/**`, root `scripts/e2e*`, deploy files (`Dockerfile`, `render.yaml`/`fly.toml`, root `.env.example`) | everything |
| **Integrator** | root `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `packages/api-client/**`, `docs/specs/INTEGRATION.md` | |

A lane that needs a change in someone else's folder (e.g. a new api-client method, a new
endpoint) writes it into its final report under **NEEDS**; it does not edit the folder. Lane
UI/Voice may add a *local* wrapper in their own folder around `fetch` only if the endpoint is
listed here but missing from the client; the integrator folds it into api-client at merge.

## 2. Staff UI screens → API (Lane UI, `apps/web/src/staff/**`)

All via `createStaffClient({ baseUrl: VITE_API_URL })` (cookies, `credentials: 'include'`).

| Screen | Calls | Notes |
|---|---|---|
| Login | `auth.signIn(email, password)` → `{ twoFactorRedirect: true }` | rate limited 5/min; show the API error message |
| 2FA | `auth.verifyTotp(code)` → session cookie; then `me()` | 6-digit TOTP; demo accounts' TOTP secrets are printed by the API at startup in DEMO_MODE |
| Session guard | `me()` on load; 401/403 → Login; `MFA_SETUP_REQUIRED` → "ask a lead" | |
| Inbox (`/staff`) | `inbox()` → `{ cards: DecisionCard[] }` (already most urgent first) | card: title, summary (≤2 lines), priority, deadline, reasons (with sources), consequences, requiredApprover |
| One-tap confirm | `decide({ cardId, outcome: 'confirm' })` | show `denials[]` ("needs a lead") |
| Alternatives | `decide({ cardId, outcome: 'choose_alternative', optionId })` | from `card.alternatives[]` |
| Reject / edit | `outcome: 'reject', reason` / `outcome: 'edit', edits[]` | reject needs a reason |
| Batch confirm | `decide([{cardId, outcome:'confirm'}, …])` → 200/207/422 per-card results | multi-select on the inbox |
| Ticket tree (`/staff/tickets/:id`) | `ticket(id)` → `{ ticketId, kind, parentId, nextActor, ticket, children[] }` | show owner (`ticket.owningTeam`), assignee, `nextActor`, `ticket.blockingChild` (highlight that child), priority + reasons; children are clickable; parent link via `parentId` |
| Ticket actions | `claim/release/handover/accept/decline/escalate` | only buttons that make sense for `nextActor` |
| Buildings (`/staff/buildings`, `/staff/buildings/:id`) | `buildings()`, `building(id)` → `BuildingView` | occupancy now and 7 nights, free units, open tickets grouped by priority with `priorityReasons` visible, who acts next |
| Team queue | `queue()` | optional list under the inbox |
| Live updates | `subscribeStream({ baseUrl, onMessage })` | on `event` → refetch inbox / open ticket / building (debounce 300 ms). Notices carry ids and types only. |
| Demo bar | `health().demoMode`; `demo.reset()`, `demo.advance(until)` | "Reset" and "Advance to …" (presets: 28 Nov 10:40, 12:00, 18:30, 23:40; free datetime). Lead only. |
| Guest link | `guestLink(reservationId)` → token → show link/QR | staff → guest hand-off (D5) |

## 3. Guest UI → API (Lane UI, `apps/web/src/clients/**`)

`createGuestClient({ baseUrl: VITE_API_URL, token })`. Replace mocks behind the existing
client interfaces in `apps/web/src/clients/types.ts` (keep screens unchanged):

| Mock | Real |
|---|---|
| `mock/tickets.ts` `listCases` / `getCase` | `status()` → `tickets: GuestView[]` mapped into `GuestCaseView` (headline → title, status → stage, nextStep/timeWindow → nextMoment) |
| `submitGuestAction`, `createCase`, `reopenCase` | `intent({ intentId, kind, ticketId?, details })`: answers map to `guest_reports_fixed`, `guest_reports_still_broken`, `guest_confirms_move`, `guest_declines_move`, `guest_requests_*`; new issue → `guest_reports_problem` with `details.text` |
| backup key / code | `status().backupCodeReady` → button → `backupCode()`; show on screen only, never persist |
| requests, notices, history, device, upload, notifications | stay mocked (labelled "Demo"); requests may send `guest_requests_late_checkout/early_checkin/extension` intents |

## 4. Voice → API (Lane Voice, `apps/voice/**`)

`createIntakeClient({ baseUrl: ARBIO_API_URL, secret: INTAKE_WEBHOOK_SECRET })`, server-side
only (`apps/voice/apps/server`). The secret never reaches a browser or the LLM.

| Voice event today | Send instead |
|---|---|
| actionable guest speech → `v2t` triage → local `createTicketService()` parent + baby tickets | `intake.guestCase(GuestCaseInput)` from the triage extraction (one `extractionId` per extraction, stable `conversationId` = voice session id; a later extraction of the same call updates facts) |
| tool calls / guest requests ("can I check out late", "it's fixed", "still broken", "I need the code") | `intake.intent(Intent)` with `botId: 'bipo'`, `channel: 'voice'`, `intentId: 'bipo-<sessionId>-<n>'` |
| operator approves an action in the Bipo console | **removed as a write path**: staff decide in the staff inbox (`apps/web/staff`). The Bipo console may show read-only status. |

**Never actions.** The intake schemas are strict; anything like `tier`, `approved`, `amount`,
`team` is rejected. The voice agent tells the guest "I've passed this on" plus what
`/guest/status` says — never promises compensation, moves or codes.

### Tying a conversation to a reservation

1. **Web Bipo (guest app "Talk to Station")**: the guest app already has the guest token (D5).
   It passes it to the voice server when creating the session (`POST /api/sessions` body
   `guestToken`). The voice server keeps it in memory for that session only (never logged, never
   in prompts) and derives `reservationId` from `status().reservationId`. Status: **verified**.
2. **Phone**: match the caller number (E.164-normalised: strip spaces, leading `00` → `+`)
   against `reservation.guest.phone` in the data pack (`arbio_data/data/reservations.json`,
   current reservations only, today within arrival−1 … departure+1). Status: **unverified**.
   Intents/guest cases are still sent with that `reservationId`; the unverified state is
   tracked inside voice only (the strict `IntentSchema.details` has no `verification` key, and
   we keep it that way). Unverified links never send `guest_needs_backup_access`. Promotion to **verified** needs the
   caller to confirm the booking reference (`channelReservationId` or `externalId`) or arrival
   date + surname; only then the voice server may obtain a guest token via
   `intake.guestToken({ reservationId, verification: 'phone_booking_ref_confirmed' })` →
   `POST /intake/guest-token` (HMAC-signed, strict, 20/min, token lives ≤ 1 h, audited as an
   `intake_log` row without the token; only check-in − 1 day … check-out + 24 h).
3. No match → no `reservationId`; voice only gives general help and offers a callback; it may
   send an `external-event` `phone_call` (no personal data in `text`).

### Reading status back

`createGuestClient({ token }).status()` → speak `headline` + `nextStep` + `timeWindow.text`
(template text, already guest-safe). Refresh before answering "what's happening with my
issue". Only for verified conversations.

### Backup codes

Voice sends `intent({ kind: 'guest_needs_backup_access', … })`. A person confirms the card.
The code is then fetched **by the guest app on the guest's screen** (`backupCode()`); the voice
agent only says "your code is ready in the app" when `backupCodeReady` is true. The code never
enters the LLM context, transcripts, recordings, traces or logs. Over an unverified phone line:
never.

## 5. Env vars

| Var | Used by | Value (dev) |
|---|---|---|
| `PORT` | api | `8787` |
| `DEMO_MODE` | api | `true` |
| `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `INTAKE_WEBHOOK_SECRET` | api | `openssl rand -base64 32` each |
| `ALLOWED_ORIGINS` | api | `http://localhost:5173,http://localhost:5174` (Bipo console, web app) |
| `BETTER_AUTH_URL` | api | `http://localhost:8787` |
| `VITE_API_URL` | web | `http://localhost:8787` |
| `ARBIO_API_URL` | voice server | `http://localhost:8787` |
| `INTAKE_WEBHOOK_SECRET` | voice server, e2e | same value as the API's |
| `WEB_ORIGIN` | voice server | `http://localhost:5174` must also be accepted (guest app); today `http://localhost:5173` |
| `DEMO_CREDENTIALS_FILE` | api (DEMO_MODE only) | path; the API writes demo staff email/password/TOTP secret there (0600) |
| `E2E_API_URL`, `E2E_CREDENTIALS_FILE`, `E2E_ORIGIN`, `E2E_PORT` | `pnpm e2e`, `pnpm e2e:local` | see `scripts/e2e.ts`, `scripts/e2e-local.ts` |

Ports: API 8787 · voice server 3001 · Bipo console 5173 · web (guest + staff) 5174.

## 6. Demo storyline the e2e must prove (Lane API, `pnpm e2e`)

Against a running `DEMO_MODE=true` API: `POST /demo/reset` (lead, 2FA) → signed
`POST /intake/intent` or `/intake/guest-case` for **S04** (cold shower, flat 21, front building,
central heating; reservation from `packages/tickets/src/demo/script.ts`) → ticket exists
(`GET /tickets/:id`) → building incident (`POST /tickets/:id/escalate` or a second report in the
same building) → card in the right team's `GET /inbox` → that team's staff confirms
(`POST /decisions`, 2FA session) → `GET /guest/status` with a guest token from
`POST /guest-links` shows the new status → an SSE `event` arrived on `/stream` during the run.

## 7. Hard rules for every lane

- Lanes never start subagents.
- 60-minute time box. At the deadline: commit what works, write the report, stop.
- No questions to the user: decide, and list the decision in the report (the integrator copies
  it here).
- Never break `pnpm check` (root: typecheck + lint + tests for tickets, api-client, api, voice,
  web). Commit small, push often (`git push origin HEAD`).
- No secrets, codes or personal data in commits, logs, prompts or test snapshots.

## 8. Integration log (step 2)

- Merged `lane-api-int` → `lane-voice-int` → `lane-ui-int` into `integration`; `pnpm check`
  and `pnpm e2e:local` after each.
- Fix at merge: the API sends `priorityReasons` as `string[]`; the staff UI had assumed
  structured reasons (Buildings/TicketTree adapted).
- Fix at merge: the guest app now passes its guest token to `POST /api/sessions` (voice) and
  tolerates the missing operator link in that response.
- Voice keeps a local signed `requestGuestToken`; `intake.guestToken` in api-client is the
  same call (fold in later).
