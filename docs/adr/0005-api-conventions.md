# ADR 0005: API conventions of the one API

- Status: accepted (W0)
- Date: 2026-11-28
- Blueprint: R-005, E-010, SEC-001, SEC-002, V-003, D-013
- Spec: `docs/api/openapi.yaml` (generated), source `packages/contracts/src/api/operations.ts`

## Decision

- **Contract-first, generated spec.** The Zod schemas and the operation table in `packages/contracts`
  are the source. `pnpm --filter @arbio-station/contracts gen:openapi` writes `docs/api/openapi.yaml`.
  Tests fail when the YAML differs from the source, when a component lacks its `<Name>Schema` export
  (or vice versa), when a `$ref` dangles, or when `apps/api` registers a different `/v1` route set.
- **Paths:** `/v1` prefix; plural nouns; non-CRUD commands are `POST /v1/<resource>/{id}/<verb>`.
- **JSON:** camelCase (the TypeScript code base already is). Responses are open (clients ignore unknown
  fields); request bodies are closed (`z.strictObject`, unknown keys → 400).
- **Ids:** `<prefix>_<8-40 [0-9a-z]>` minted by Station (`ten_ gst_ cnv_ trn_ prb_ cas_ inc_ act_ tex_
  apr_ evd_ evl_ src_ res_ run_ fbk_ evt_ job_ fup_ ...`); `<prefix>-<id>` for ids mastered by the PMS /
  data pack (`rsv- unt- prp- bld- cty- sml-`), passed through unchanged. Legacy `cas-`/`act-`/`tsk-`
  + 12 hex stay valid until the case-core migration. Turn and utterance ids are minted by the client.
- **Time:** ISO-8601 UTC with `Z`. Local stay dates/times always travel with an IANA time zone.
  Money: integer minor units + currency.
- **Pagination:** `?cursor=&limit=` → `{ data, nextCursor }` (opaque cursor, default 50, max 200).
- **Errors:** RFC 9457 `application/problem+json` with a stable snake_case `type` (`ERROR_TYPES`).
  Every `/v1` error — including ones raised by shared middleware — is problem+json; legacy routes keep
  `{ error: { code, message } }` until they are removed.
- **Idempotency-Key** on every non-GET call (only Better Auth credential exchange is exempt, because
  replaying a sign-in would replay a session; narrowed to an explicit operationId allow-list by the
  W0-fix1 amendment). Same key + body → replay with `Idempotency-Replayed: true`;
  different body → 422 `idempotency_key_reused`; in flight → 409. Turns: `<turnId>:<revision>`. Intake:
  the source event id.
- **Concurrency:** `ETag` = case version on GET; `If-Match` on case commands; stale → 412.
- **Async:** `202` = durably accepted, never "done".
- **SSE:** frame `id: <cursor>`, `event: <type>`, `data: {"id","type","occurredAt","data"}`; resume with
  `Last-Event-ID` or `?cursor=`; replays never re-run work; 15 s comment keep-alive.
- **Security schemes:** `staffSession` (Better Auth cookie, TOTP-verified; see the W0-fix1 amendment
  for the `twoFactorChallenge` sign-in bootstrap), `guestBearer`
  (reservation-bound JWT with `guest:*` scopes), `intakeHmac` v1 (per-client key id; signature over
  timestamp, method, path+query and body hash; each signature accepted once). Voice acting for a
  verified guest sends HMAC + the guest bearer.
- **Every operation** declares `operationId`, `x-audience`, `x-required-scopes` (all required, from the
  `SCOPES` catalogue), `x-module` (owning `apps/api` folder), `x-idempotency`, `x-error-types`.
  Role → scope mapping is the policy engine's (SEC-002); clients never send roles or scopes.
- **Tenancy:** tenant from the credential only; every row and `RequestContext` carries `tenantId`.

## Consequences

- `packages/api-client` is regenerated/typed from `OPERATIONS` (operationId → method, path, body, response).
- Changing the API is one reviewed commit: contracts + regenerated YAML + route + handler.
- The legacy routes (`/tickets/*`, `/inbox`, `/guest/status`, `/intake/*`, ...) remain mounted next to
  `/v1` and are deleted per surface once its client is migrated.

## Amended (2026-11-28, W0b)

This amendment supersedes the pagination envelope above. Following Arbio's shipped REST,
camelCase, Zod, `{ data, meta }` list envelopes and resource/action event convention documented in
`orchestration/reports/S6-arbio-stack.md` (sections 2.2 and 3.5):

- Every `Page<T>`, including workspace timeline/evidence previews, is
  `{ data: T[], meta: { nextCursor: string | null, limit: number, hasMore: boolean } }`.
  `limit` is the effective requested size (default 50, maximum 200), and `hasMore` is true iff
  `nextCursor` is non-null. Clients migrate `page.nextCursor` to `page.meta.nextCursor`;
  workspace previews also migrate `items` to `data`. Single-resource responses stay bare objects.
- Existing domain events and SSE frames retain `id`, `type`, `occurredAt` and `data` and add
  `eventId = id`, `resource` and `action`. Split `type` at its first dot, e.g.
  `action.execution_confirmed` gives resource `action` and action `execution_confirmed`.
  Producers can use `eventEnvelope(id, type)`; schemas reject mismatched aliases.
  SSE `eventId` aliases the frame cursor; a nested domain event retains its own event id.
  Firehose frames keep type `change` and derive resource/action from `data.eventType`, also exposing
  them in the notice payload alongside its existing domain `data.eventId`.

The YAML is regenerated from these Zod contracts; the original SSE transport and event type names remain.

## Amended (2026-11-28, W0-fix1)

Review R-W0 / gate Q-W0 corrections:

- **Staff sign-in bootstrap.** Better Auth creates NO session at the password step of a TOTP-enrolled
  account: it clears `arbio.session_token` and sets the signed challenge cookie `arbio.two_factor`
  (`__Secure-` prefixed in production, 10 min). A new security scheme `twoFactorChallenge` (cookie
  `arbio.two_factor`) models it. `verifyTotp` is the only operation that accepts it, with security
  `twoFactorChallenge | staffSession`: the challenge (sign-in) or the not-yet-MFA-verified session of
  an account that is enrolling (`signInEmail` → `enableTwoFactor` → `verifyTotp`). Either way a new
  MFA-verified `staffSession` replaces it. `enableTwoFactor`, `getTotpUri` and `signOut` keep
  `staffSession` with `x-mfa-required: false`. `SignInEmailResponse` documents both password-step
  outcomes. `apps/api/test/auth.test.ts` pins the cookie names to the contract constants
  `TWO_FACTOR_CHALLENGE_COOKIE` / `STAFF_SESSION_COOKIE`.
- **Idempotency exemptions are an explicit allow-list**, not "everything under `/v1/auth`".
  `IDEMPOTENCY_EXEMPTIONS` (operationId → reason, emitted as `x-idempotency-exemption`) is the only
  source; every other non-GET operation, including any future `/v1/auth/*` route, requires
  `Idempotency-Key`. Tests pin the exact set:
  - `signInEmail` — credential exchange. Keys are scoped to tenant + principal and no principal exists
    yet; a replayed response would hand out another challenge/session.
  - `verifyTotp` — credential exchange. The challenge is single-use; a replayed response would re-issue
    a session cookie.
  - `enableTwoFactor` — the response carries `totpURI` (the TOTP shared secret). A replay store would
    persist a second copy of an MFA secret. A retry rotates the pending, still unverified secret, and
    only the latest URI verifies, so a duplicate call is harmless.
  - `getTotpUri` — secret-bearing response as above, and no side effect (a read gated by the password).
  - `signOut` — naturally idempotent (ending an ended session is a no-op), and after success no
    principal is left to scope a key to.
  Removing an entry makes the header required for that operation; adding one needs this ADR.
