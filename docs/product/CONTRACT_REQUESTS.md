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
- Status: open
