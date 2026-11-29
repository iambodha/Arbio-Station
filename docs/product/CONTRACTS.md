# Arbio Station v1: frozen contracts

Types live in `packages/api-client/src/contracts.ts` (plus `BackupCodes` and the existing shapes in `clients.ts`, and `StreamNotice` in `sse.ts`). Client methods for every route are in `packages/api-client/src/clients.ts`. This file adds the routes, auth, status codes and behaviour.

**Change process:** do not edit these yourself. Write the request (what, why, who is affected) to `docs/product/CONTRACT_REQUESTS.md` and tell the lead.

Conventions:
- **Base path.** Browsers use `/api` (one origin, see ARCHITECTURE §3). The routes below are written without the `/api` prefix.
- **Errors.** `{ error: { code, message, issues? } }`. The codes used everywhere are:
  - `VALIDATION_FAILED` (400), `UNAUTHENTICATED` (401), `MFA_SETUP_REQUIRED` (403)
  - `FORBIDDEN` / `POLICY_DENIED` (403), `NOT_FOUND` (404), `CONFLICT` / `INVALID_TRANSITION` (409)
  - `PAYLOAD_TOO_LARGE` (413), `UNSUPPORTED_MEDIA_TYPE` (415), `RATE_LIMITED` (429)
  - `UPSTREAM_UNAVAILABLE` (503)
- **Lists.** `{ data, meta: { nextCursor, total } }`. Cursors are opaque.
- **Times.** ISO-8601 UTC (`Z`) from the API. Inputs accept any offset.
- **Auth legend:**
  - **staff:** 2FA session cookie.
  - **lead:** staff with the role `lead`.
  - **guest:** `Authorization: Bearer <guest JWT>`.
  - **HMAC:** `x-arbio-timestamp` + `x-arbio-signature`.
  - **grant:** the voice join grant.

## 1. Staff: tickets

| Method | Path | Auth | Body / query | Response | Notes |
|---|---|---|---|---|---|
| GET | `/tickets` | staff | `TicketQuery` (arrays as repeated keys) | `TicketList` | Root tickets only (incidents, cases). Default hides closed/cancelled/merged; default sort is priority desc, then dueAt asc. `meta.viewCounts` for all six views. `q` matches ticket id, title, summary, guest name and unit name (case-insensitive). |
| GET | `/tickets/:id/detail` | staff | none | `TicketDetail` | Full workspace payload. `GET /tickets/:id` (tree) stays as is. |
| POST | `/tickets` | staff | `CreateTicketRequest` | `201 { ticketId }` (`200` on repeat `requestId`) | Staff-created case, `channel: 'staff'`. The core applies priority floors. |
| POST | `/tickets/:id/notes` | staff | `AddNoteRequest` (1..4000 chars) | `TicketCommandResult` | Internal note. Redacted for codes, never guest-visible. |
| POST | `/tickets/:id/status` | staff | `ChangeStatusRequest` | `TicketCommandResult`; `409 INVALID_TRANSITION` | Uses the core state machine. `to: 'closed'` runs the close guards and returns `409` with the `closeBlockers` list in `issues`. |
| POST | `/tickets/:id/actions/:actionId/execute` | staff | `{ result? }` | `TicketCommandResult` | Existing route. |
| POST | `/tickets/:id/attachments` | staff | raw body: `image/jpeg`, `image/png`, `image/webp`, `image/heic` or `application/pdf`, ≤ 10 MB; optional `x-file-name` header | `201 Attachment` | |
| GET | `/attachments/:id` | staff, or guest of the attachment's ticket's reservation | none | the bytes, with `content-type`, `cache-control: private, no-store` and `x-content-type-options: nosniff` | |
| POST | `/tickets/:id/conversations` | staff | `{ conversationId }` | `TicketCommandResult` | Manual link. Voice links automatically. |
| | `/tickets/:id/claim`, `release`, `handover`, `accept`, `decline`, `escalate` | staff | | | Unchanged (existing). |
| GET | `/inbox` | staff | | | Unchanged (existing). |
| POST | `/decisions` | staff | | | Unchanged (existing). |
| GET | `/buildings`, `/buildings/:id` | staff | | | Unchanged (existing). |

`TicketDetail.timeline` is the plain-language event list, oldest first:
- `label` is English;
- `eventType` lets the UI translate known types;
- codes are already redacted.

`allowedCommands` and `allowedStatuses` are computed for the caller.

## 2. Staff: directory, reservations, guest links, enrolment

| Method | Path | Auth | Response | Notes |
|---|---|---|---|---|
| GET | `/me` | staff | unchanged, plus `name` and `email` in `actor` | |
| GET | `/staff/directory` | staff | `StaffDirectory` | For handover pickers and assignee filters. |
| GET | `/reservations` | staff | `Paged<ReservationSummary>` | From the PMS adapter. `q` matches guest name, booking ref, reservation id and unit name. |
| POST | `/guest-links` | staff (GC team or lead) | `201 GuestLink` | `url` = `${PUBLIC_BASE_URL}/s/<reservationId>#t=<token>`. |
| GET | `/guest-links?reservationId=` | staff | `{ links: GuestLinkInfo[] }` | |
| POST | `/guest-links/:linkId/revoke` | staff (GC team or lead) | `GuestLinkInfo` | The token is refused immediately afterwards (`401 TOKEN_REVOKED`), including voice sessions. |
| GET | `/enrollment/:token` | none (token) | `EnrollmentInfo`; `404` when used or expired | |
| POST | `/enrollment/:token/password` | none (token) | `EnrollmentTotp` | Password ≥ 12 chars. Can be repeated until verified. |
| POST | `/enrollment/:token/verify` | none (token) | `{ ok: true }` plus a 2FA session cookie | Consumes the token. |

**CLI.** `pnpm staff:create --email <e> --name "<n>" --team <TeamId> [--role lead|senior]` prints the enrolment URL once, to the terminal only. `pnpm staff:reset --email <e>` issues a new enrolment link and disables the old credentials.

## 3. Staff: conversations and takeover

| Method | Path | Auth | Response | Notes |
|---|---|---|---|---|
| GET | `/conversations?active=&ticketId=&cursor=` | staff | `Paged<ConversationSummary>` | `active=true` lists live sessions for the Live view. |
| GET | `/conversations/:id` | staff | `Conversation` | With all turns. |
| GET | `/conversations/:id/recording` | staff | audio (`audio/wav`) or `404` | Only if recorded. |
| POST | `/conversations/:id/join` | staff | `JoinGrant` | Grant: HS256 JWT `{ sub: staffId, name, sid: voiceSessionId, cid: conversationId, aud: 'voice-operator', exp ≤ 10 min }`, signed with `VOICE_GRANT_SECRET`. `409` if the conversation has ended. |

**Voice server side** (paths under `/voice`, owned by Agent B, consumed by ops):

| Method | Path | Auth | Body | Response | Notes |
|---|---|---|---|---|---|
| POST | `/voice/api/sessions` | guest token (required) | `{ guestToken, language, unitId? }` | guest session tokens | `401` without a valid, unrevoked guest token. |
| POST | `/voice/api/sessions/:sessionId/operator` | grant | `{ grant }` | `{ operatorToken, expiresAt }` | Token valid for that session only. |
| POST | `/voice/api/sessions/:sessionId/mode` | operator token of that session | `{ mode: 'ai' \| 'direct' \| 'translated' }` | | Take over (`direct`/`translated`) and hand back (`ai`). |
| WS | `/voice/api/sessions/:sessionId/socket` | token in the first `authenticate` frame | | | Unchanged protocol (`packages/voice-protocol`). |

## 3b. Confirm before a ticket (voice server ↔ guest app, WebSocket)

Defined in `packages/voice-protocol` (`TicketProposal`, `ServerEvent` `ticket_proposal`, `ClientCommand` `ticket_proposal_answer`).

**Server to guest.** `{ type: 'ticket_proposal', proposal }` is sent on every status change:
- `awaiting_confirmation`: the guest app shows the card with **Send** / **Not now**, and the agent asks out loud.
- `sending`, then `sent` (with `ticketId`, the API id) or `failed` (`retrying: true` while the outbox keeps trying).
- `declined`.

**Guest to server.** `{ type: 'ticket_proposal_answer', proposalId, confirm }` when the guest taps.
- A spoken "yes" or "no" is handled by the agent (`answer_ticket_proposal` tool) and produces the same status events.
- Only the guest role may answer. No ticket is created without `confirm: true`, whether tapped or spoken.

## 4. Intake (voice server → API, HMAC)

| Method | Path | Body | Response | Notes |
|---|---|---|---|---|
| POST | `/intake/guest-case` | `GuestCaseInput` + **`guestConfirmed: true`** (required for `conversationId`-bearing voice/chat cases) | unchanged | Without guest confirmation: `422 GUEST_CONFIRMATION_REQUIRED`. |
| POST | `/intake/intent` | unchanged | | A bot can no longer confirm a fix (bug #5): `guest_reports_fixed` from a bot becomes a "guest says fixed" fact that asks the guest to confirm in the app. |
| POST | `/intake/guest-token` | unchanged | | |
| POST | `/intake/conversations` | `ConversationUpsert` | `200 ConversationUpsertResult` | Idempotent per `conversationId` and turn `id`. Turns are appended, never rewritten. The API links the conversation to each ticket opened with that `conversationId`, plus `ticketIds`. |

## 5. Guest (Bearer guest token; the reservation always comes from the token)

| Method | Path | Response | Notes |
|---|---|---|---|
| GET | `/guest/stay` | `GuestStay` | Guest-visible fields only (allowlist plus a no-leak test). Approved late check-outs, early check-ins and extensions are applied (`checkOutTime`, `checkInTime`, `checkOut`). |
| GET | `/guest/access` | `GuestAccess` | Own active smart-lock codes inside their window. Otherwise `codes: []`. |
| GET | `/guest/guide` | `GuestGuide` | Knowledge entries with `published`, `aiEligible` and the `guest-faq` tag, linked to the unit, property or city, in the guest's language when available. Plus unit facility info. |
| GET | `/guest/tickets` | `GuestTickets` | Every view has the real `ticketId`. |
| GET | `/guest/tickets/:id` | `GuestTicketDetail` | `404` if not this guest's. |
| GET | `/guest/status` | `GuestStatus` | Kept for the voice server. Same tickets as `/guest/tickets`, but `GuestView` items. |
| POST | `/guest/reports` | `202 GuestReportResult` (`200` duplicate) | Report from the app, `channel: 'guest_app'`. Attachments must be the guest's own uploads. |
| POST | `/guest/attachments` | `201 Attachment` | Raw image body, ≤ 10 MB, image types only. Not tied to a ticket until reported. |
| POST | `/guest/intents?lang=` | `202 GuestIntentResult` (`200` duplicate) | Requests (`GuestRequestKind`) and answers (`question.answers[].intent`). For a request the result carries `request: GuestRequest` (Station's instant check, status, timeline; a duplicate returns the first answer). See "Guest requests" below. |
| GET | `/guest/requests?lang=` | `{ requests: GuestRequest[] }` | Newest first. `lang` = `en`, `de`, `it` or `fr` (default: the booking's language). |
| GET | `/guest/notifications` | `{ notifications: GuestNotification[] }` | From `RecordGuestNotified` / guest notices, as templates, plus one entry per request outcome (`id` = `request:<requestId>:<status>`, status approved, declined or done). |
| POST | `/guest/notifications/read` | `{ ok: true }` | |
| POST | `/guest/backup-code` | `BackupCodes` (fixed type: `kind`, nullable `lockId` and `validUntil`) | Unchanged gate. |

### Guest requests (additive)

`GuestRequestKind`:
- `guest_requests_late_checkout` (`details.requestedTime`)
- `guest_requests_early_checkin` (`details.requestedTime`)
- `guest_requests_extension` (`details.requestedDate` and/or `details.nights`)
- `guest_requests_item` (`details.item`: `baby_cot` | `high_chair` | `towels` | `bedding` | `other`; `details.text` ≤ 1000 only with `other`, dropped otherwise)
- `guest_requests_parking` (`details.requestedDate` first day, `details.untilDate` last day; default: the stay)
- `guest_requests_cleaning` (`details.requestedDate`, a day between arrival and departure)

`GuestRequest` keeps its fields and adds (all optional for old clients):
- `status`: `received` → `checking` → `approved` / `declined` / `done` (`checking` and `done` are new values);
- `title`, `statusText`: one plain line each;
- `reason`: why it was declined (Station's check when it was not possible, else a generic line); never staff text;
- `check`: `{ outcome: 'possible' | 'partly' | 'not_possible' | 'checking', text, feeNote }`: Station's instant answer from the planner's feasibility logic. `feeNote` ("If there is a fee, Arbio tells you before confirming.") where Arbio may charge; no amounts;
- `alternative`: `{ kind, details, label }`: another request that works ("Ask for 12:30 instead"), sent as a new `POST /guest/intents`;
- `timeline`: `{ at, step: status | 'checked', text }[]`, oldest first.

All texts are core templates (`packages/tickets/src/guest-view/requests.ts`) in EN/DE/IT/FR. Nothing from notes, staff or the guest's own words reaches these fields.

## 6. Live updates (SSE) and notifications

- `GET /stream` (staff) sends `ready`, `event` (`StreamNotice` with `resource`, `ticketId` and `conversationId`), `heartbeat` and `reset`.
  - `Last-Event-ID` replays missed notices from a bounded in-memory window (≥ 10 000 notices or 1 h). Otherwise the server sends `reset`.
  - The session is re-checked every heartbeat. A signed-out or expired session gets the stream closed.
- **Notifications** (`packages/notify`):
  - apps/api calls `Notifier.send(OutboundMessage)`.
  - It records `NotificationAttempted { kind, to: hash, delivered, reason }` on the ticket stream. The timeline kind is `guest_notified` or `other`.
  - Default notifier: `disabledNotifier` when `SMTP_URL` is unset.

## 7. Removed from the API surface

These go away:
- `/demo/reset`, `/demo/advance`
- `health.demoMode`
- `DEMO_MODE`, `DEMO_CREDENTIALS_FILE`
- `pnpm demo:login`
- `scripts/e2e.ts` demo storyline (replaced by the QA suite)

`api-client`'s `demo.*` is marked deprecated until apps/ops drops the demo bar.

## 8. Environment variables (new)

| Var | App | Purpose |
|---|---|---|
| `PUBLIC_BASE_URL` | api | Origin used in guest links and emails, e.g. `https://station.arbio.com` |
| `VOICE_GRANT_SECRET` | api, voice | ≥ 32 bytes, signs operator join grants |
| `ATTACHMENTS_DIR` | api | Default `.data/attachments` |
| `PGLITE_DIR` | api | Default `.data/pglite` (on disk). In production use `DATABASE_URL`. |
| `SMTP_URL`, `SMTP_FROM` | api | Email channel (`smtp://user:pass@host:587`) |
| `STAFF_ALERT_EMAILS` | api | Comma list for urgent-ticket and handover alerts |
| `ARBIO_API_URL` | voice | API base (server-to-server) |
| `OUTBOX_DIR` | voice | Default `.data/outbox` |
| `VITE_API_URL` / `VITE_VOICE_URL` | guest, ops | Default `/api` / `/voice` |
