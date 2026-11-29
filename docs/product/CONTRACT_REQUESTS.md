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
