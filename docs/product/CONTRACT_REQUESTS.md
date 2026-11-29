# Contract change requests

Append one entry per request. Never edit `packages/api-client/src/contracts.ts` or
`docs/product/CONTRACTS.md` yourself: the lead decides and updates them.

Template:

```
## <date> <agent>: <short title>
- What: the change (types, route, field)
- Why: what breaks or is missing without it
- Affects: which apps/agents
- Status: open | accepted | rejected (lead)
```

## 2026-11-29 Agent A: `@arbio-station/api-client/contracts` subpath export
- What: `packages/api-client/package.json` gains an export `"./contracts"` (contracts.ts only). No type changed.
- Why: apps/api imports the contract types; the root entry pulls in `http.ts`, which needs DOM lib types (`RequestCredentials`, `BodyInit`) that the Node-only API does not have.
- Affects: apps/api only (others keep using the root entry).
- Status: applied by A, needs lead review

## 2026-11-29 Agent A: staff `POST /tickets` `attachmentIds` has no source
- What: CONTRACTS §1 lets staff pass `attachmentIds` to `POST /tickets`, but the only staff upload route is `POST /tickets/:id/attachments` (already bound to a ticket). Request: either drop the field or add `POST /attachments` (staff, unbound upload).
- Why: today the API accepts only unused uploads of the caller, so any id is refused (400). Workaround for ops: create the ticket, then upload to it.
- Affects: C (ops)
- Status: open

## 2026-11-29 Agent A: Arbio guest line for `GuestStay.contacts`
- What: the PMS pack has no published Arbio guest phone line; `contacts` is only `112`. Request a config value (e.g. `GUEST_LINE_PHONE`) the lead/platform can set.
- Why: no invented numbers (no fake data).
- Affects: D (guest), E (env)
- Status: open

## 2026-11-29 Agent A: notes on behaviour the contract leaves open (implemented, please confirm)
- Guest-facing status changes are recorded as an in-app notice (`GuestNotified`, channel `app`) plus an e-mail attempt. That notice also satisfies the close guard "guest told", so a confirmed fix (`status: resolved_pending_guest_notice`) closes the ticket by itself when nothing else blocks; the guest then sees `closed`.
- Staff-created tickets are `after_notice` (the guest does not see them until Guest Communication told them). There is no route to record such a notice yet: request `POST /tickets/:id/guest-notice` if ops needs it.
- `POST /tickets/:id/status` maps `to`: `resolved_pending_guest_notice` → ConfirmFix, `cancelled` → Cancel, `in_progress` from resolved/closed/fix_reported → Reopen, else ChangeStatus.
- `TicketRow.channel` for `/intake/guest-case` is the channel of the conversation if the voice server upserted it first, else `voice`.
- `GET /attachments/:id` for a guest: their own uploads and any attachment of a ticket about their reservation (as CONTRACTS says); `GuestTicketDetail.attachments` lists only their own uploads.
- Added (not in CONTRACTS): `POST /admin/staff/create|reset`, HMAC-signed with a key derived from `BETTER_AUTH_SECRET`, used by the staff CLI so a PGlite directory is never opened by two processes.
- Voice tokens from `/intake/guest-token` are separate links; revoking a guest link does not revoke them (they live ≤ 1 h). The voice server must re-check the guest's own token (`/guest/status` → `401 TOKEN_REVOKED`).
- Status: open (lead review)

## 2026-11-29 Agent A: Dockerfile needs notify + api-client builds
- What: apps/api now depends at runtime on `@arbio-station/notify` and at build time on `@arbio-station/api-client` (types). The Dockerfile must `COPY packages/notify` and `packages/api-client`, build with `pnpm -r --filter "@arbio-station/api..." build`, and copy `packages/notify/dist` into the runtime stage. The compiled CLI is `dist/scripts/staff.js`; `dist/scripts/migrate.js` stays.
- Why: A does not own the Dockerfile; without this the image build fails.
- Affects: E / lead

## 2026-11-29 Agent B (voice): operator join also returns a human token
- What: `POST /voice/api/sessions/:sessionId/operator` answers `{ operatorToken, humanToken, expiresAt }` (`OperatorAccess` in `packages/voice-protocol`). `humanToken` is the staff member's media seat for take over (`direct`/`translated` need a `human` participant to speak). Both tokens are valid for that one session, 1 h.
- Why: the operator role cannot send audio; without a human seat staff cannot actually talk after taking over.
- Affects: Agent C (ops live view), CONTRACTS.md §3 table.
- Status: open

## 2026-11-29 Agent B (voice): `case_draft` / `ticket_status` server events are dead
- What: the voice server no longer sends `case_draft` or `ticket_status` (local drafts and local ticket ids are gone). They stay in `ServerEvent` marked `@deprecated` only because `packages/voice-client` still handles them; drop the handlers there, then remove them from the protocol (and the `cases.ts` local-ticket schemas). Also dead on the server: `/api/units`, `/api/sessions/:id/case-*`, `/documents*`, `/api/tickets*`, `/api/cases`, `/api/kb-drafts*`, `/api/proactive/*`, `/api/situations` (voice-client `lib/api.ts` still has callers).
- Why: guests and staff must only see API ticket ids.
- Affects: voice-client (C/D), guest app (D).
- Status: open

## 2026-11-29 Agent B (voice): voice session creation body
- What: `createSessionSchema` is now strict `{ guestToken (required), language, humanLanguage?, transport?, unitId? }`; `reservationId` in the body is refused (400). Missing/refused token → 401, API unreachable → 503 `upstream_unavailable`, API not configured → 503 `arbio_api_not_configured`, unit not covered by the token → 400 `unit_mismatch`. Response `GuestSessionCreated` (guest token and link only). New `GET /voice/api/sessions/:id/proposals` lists current proposals (any token of the session).
- Why: CONTRACTS.md §3 (guest token required); the old guest client retried without `unitId` and fell back to a mock.
- Affects: Agent D (guest voice client).
- Status: open

## 2026-11-29 Agent B (voice): API behaviour the voice server relies on
- What: (1) `POST /intake/guest-token { reservationId, verification: 'web_guest_token' }` re-issues a guest token for a session the voice server verified before a restart; it must refuse revoked links. (2) `/intake/intent` and `/intake/guest-case` idempotent by `intentId` / `extractionId` (the outbox may resend after a crash). (3) `/intake/conversations` idempotent per turn id. (4) `GET /guest/access` is read by the voice server only to teach its code guard which codes to withhold (never forwarded). (5) Join grant claims `{ sub, name, sid, cid, aud: 'voice-operator', exp ≤ 15 min }` HS256 — `name` is used as the staff speaker name.
- Why: outbox retry, restart recovery, code guard.
- Affects: Agent A.
- Status: open
