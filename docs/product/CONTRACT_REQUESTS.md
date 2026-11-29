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

## 2026-11-29 Agent D (guest): `ticket_proposal` missing from voice-client's server-event schema
- What: `packages/voice-client/src/lib/protocol.ts` `serverEventSchema` has no `ticket_proposal` member, so `decodeServerEventFrame` (and `ArbioStationSocketClient`) drop the frame as invalid. Agent D added, without touching existing exports, `lib/stationSocket.ts` (`ticketProposalSchema`, `decodeStationEventFrame`, `StationSocketClient`) and the guest app uses it. Proposal: fold `ticket_proposal` into `serverEventSchema` at merge and retire the duplicate socket client.
- Why: without it the confirm-before-ticket card never appears.
- Affects: guest, ops (Agent C if it shows proposals), voice-client.
- Status: open

## 2026-11-29 Agent D (guest): `POST /voice/api/sessions` body and response for guests
- What: the guest app sends exactly `{ guestToken, language }` (CONTRACTS §3) and reads `session.id`, `session.providers[]` (`gemini-voice.configured` decides "Station unavailable") and `tokens.guest`. Today `createSessionSchema` is `.strict()` without `guestToken`, so the voice server answers 400 until Agent B lands it. voice-client's `sessionCreatedSchema` still requires `human`/`operator` tokens; the guest app does not use it, so the guest-only response may drop them.
- Why: guest voice sessions need the token; the response must not carry operator tokens.
- Affects: guest, voice (Agent B).
- Status: open

## 2026-11-29 Agent D (guest): Italian in `languageSchema`
- What: the guest app maps `it` → `en` in one place, `toVoiceLanguage` in `apps/guest/src/clients/voice.ts`. When `'it'` lands in voice-protocol, make it the identity.
- Affects: guest, voice.
- Status: open (lead flips at merge)

## 2026-11-29 Agent D (guest): stable code for a revoked guest link
- What: CONTRACTS §2 says `401 TOKEN_REVOKED`; `apps/api` currently answers `401 GUEST_TOKEN_INVALID` with message "Guest link revoked" (and `GUEST_TOKEN_EXPIRED` for expiry). The guest app accepts both (code contains REVOKED, or the message says revoked). Ask: always send `TOKEN_REVOKED` (or `GUEST_TOKEN_REVOKED`).
- Why: the guest sees a different line for expired vs revoked links; matching on message text is brittle.
- Affects: guest, api (Agent A).
- Status: open

## 2026-11-29 Agent D (guest): `Attachment.url` base
- What: confirm `Attachment.url` is relative to the API base without the `/api` prefix (e.g. `/attachments/att-1`). The guest app fetches it as `joinUrl(VITE_API_URL, url)` with the bearer token (images need auth, so it shows them from blob URLs).
- Why: `/api/api/...` or a missing prefix breaks every photo.
- Affects: guest, ops, api.
- Status: open

## 2026-11-29 Agent D (guest): answered questions on `GuestTicket`
- What: add `question.answeredAt` / `answeredLabel` (or drop `question` once the guest answered) on `GuestTicket`.
- Why: an answer becomes a staff proposal, so the question stays on the ticket until staff act. Today the guest app remembers in `sessionStorage` what was answered so it does not ask again; a new tab or device shows the buttons again.
- Affects: guest, api.
- Status: open

## 2026-11-29 Agent D (guest): api-client pulls the case core into browser bundles
- What: `packages/api-client/src/clients.ts` imports runtime Zod schemas from `@arbio-station/tickets` for the intake client, so a browser importing `createGuestClient` also bundles the core (and its node-only data loader). The guest build works around it with `treeshake.moduleSideEffects` for `packages/tickets` (vite.config.ts). Ask: move the intake client to a subpath export (`@arbio-station/api-client/intake`) or mark `@arbio-station/tickets` `"sideEffects": false`.
- Why: without the workaround the guest entry chunk is 532 kB and Vite warns about `node:fs/promises`.
- Affects: guest, ops, api-client (Agent A).
- Status: open
