# Security: Arbio Station case core and API

Scope: `packages/tickets` (case core) and `apps/api` (HTTP API). Status: hackathon build,
reviewed for the threats below. Report issues to the case-service owner, never in public
channels.

## Data classification

| Class | Examples | Where it may live | Never |
|---|---|---|---|
| **Access secrets** | smart-lock and door codes, key box codes, garage codes, wifi passwords | the data pack (smart_locks.json, units.json, knowledge.json), and the one response that shows a verified guest their own approved code (`POST /guest/backup-code`, `Cache-Control: no-store`) | events, proposals, decision cards, read tables, `/stream`, logs, LLM or planner context, error messages |
| **Personal data** | guest names, emails, phone numbers | the data pack and the `personal_data` table (referenced by id); free text is cleaned before it becomes an event | events, proposals, cards, logs, `/stream`, other guests' views |
| **Internal** | internal notes, costs, owner info, staff ids, team assignments | events, read tables, staff endpoints (2FA) | guest views, guest endpoints |
| **Public** | building names, check-in times, generic tips | anywhere | |

Events reference people and places by resource id (`rsv-…`, `unt-…`, `sml-…`, `slc-…`).
`AccessCodeReleased` records which access-code resource was shown to which reservation, never
the code itself.

## Threats and mitigations

| Threat | Mitigation |
|---|---|
| **Cross-guest access** (guest A reads guest B's case or code) | Guest tokens (jose HS256, issuer/audience checked) are scoped to one reservation and expire at check-out + 24 h. Every guest route takes the reservation from the token, never from the body (unknown body keys are rejected). Guest views are built from templates only; intents naming another guest's ticket are refused (`RESERVATION_NOT_IN_CASE`); a backup code is released only to the token's own reservation. Tested end to end. |
| **Stolen guest link** | Short life, one reservation, read-own-status and send-intents only; a code release additionally needs a one-tap human approval, the booking window, agreeing sources and works once; rate limits on `/guest/*` (60/min per IP). Links are issued only by Guest Communication or a lead (2FA), each audited on the hash-chained station stream (`GuestLinkIssued`: who, reservation, link id, expiry); the token is never stored or logged. Guest-app intents are recorded as the guest's own action with the link's session (`GuestIntentReceived`), so a stolen link is traceable. |
| **Prompt injection** (guest text, a bot or an LLM planner tries to grant itself actions) | Bots send intents, never actions. Intent, guest-case and external-event schemas are strict (no `tier`, `approved`, `amount` …). All planner output, rule-based or LLM, is untrusted: `validatePlannerOutput` (Zod), then the core decides tiers, approvers, owner consent and guest scoping as for any input. Proposals are only recorded; a person decides on a card; only `safe_auto` actions run automatically. The planner context holds resource ids and guest-safe facts only, never codes or personal data. |
| **Leaked codes** | Codes are never written to events, proposals, cards, read tables or logs; the release path reads the code from the data pack at response time, and no other action can hand out a code (`ExecuteAction` refuses all code-sending actions). Free text from outside (extraction summaries, partner notes, guest statements, staff notes and reasons) is cleaned in the core before it becomes an event: guest names, emails, phones, 4–6 digit codes and every secret of the pack by exact match (wifi passwords too). Tests scan event streams, read models, audit rows, `/stream` notices, logs and demo payloads for every secret in the pack (derived from the data, wifi passwords included). The logger redacts sensitive keys (`password`, `secret`, `token`, `code`, `pin`, `wifi`, `email`, `phone`, guest names …) and 4–8 digit code-like strings, emails, phones and bearer tokens in values. Request and response bodies are never logged; the access log has method, path (no query), status, duration, request id. |
| **Webhook spoofing** (fake extraction, bot or partner events) | Every `/intake/*` request needs `x-arbio-signature: sha256=HMAC-SHA256(secret, timestamp + "." + rawBody)` and `x-arbio-timestamp` within ±300 s; constant-time comparison over the exact raw body; each signature is accepted once (replay cache); body limit 256 KB. Intake is idempotent per extraction / intent / event id. |
| **Insider changes** (someone edits history in the database) | `events` is append-only twice over: the app's role `arbio_app` has `SELECT, INSERT` only (no UPDATE, DELETE, TRUNCATE), and a trigger rejects UPDATE/DELETE/TRUNCATE for everyone except whoever drops it (owner). `audit_trail` and `intake_log` are insert-only for the app as well. Every event row is hash-chained (`hash = sha256(prev_hash + canonical event JSON)`, one global chain, advisory lock, no forks). `GET /audit/chain` recomputes the chain and reports the first broken position and why; pass an exported head (`?position=&hash=`) to also detect deleted newest rows or a full re-chain. |
| **Account takeover** | Email + password **and mandatory TOTP**. A session is 2FA-verified only when created by `/two-factor/verify-totp`; the flag cannot be changed later (update hook). Every staff route requires a 2FA-verified session of a provisioned account (team, staffId). Sign-in 5/min, 2FA 10/min per IP; 5 TOTP attempts per challenge, account lock after 10 failures; trusted devices rejected; sign-up, email change, 2FA disable and backup codes are not routed. Cookies: `HttpOnly`, `SameSite=Strict`, `Secure` + `__Secure-` prefix in production; 12 h sessions. |
| **Privilege escalation** (a member approves what only a lead may, or edits a card into another guest's action) | Authority is enforced in the core: approver team/role, compensation ladder, two-person FinOps + senior, owner consent, lead-only learning decisions. `team`, `role`, `senior`, `staffId` are server-side fields no request can set. A decision is accepted only for a card in the person's own inbox; an edit can change values but never a step's kind, ticket, action type, guest or template, and the core refuses any action for a reservation that is not on the case. The core re-checks every command a decision causes. Every denial is an audited `PolicyEvaluated` event (403 `POLICY_DENIED` for direct commands). Demo controls: leads only, `DEMO_MODE` only. |
| **Injection / malformed input** | Zod at every boundary (validation errors name paths, never values), request size limits (64 KB, 8 KB under `/auth`), Drizzle parameterised queries, typed error responses without stack traces. Aikido Zen is the first import of the API entry point and, because the app is native ESM, is preloaded in production (`node --require @aikidosec/firewall/instrument dist/index.js`; `pnpm dev` under tsx is not protected). `AIKIDO_BLOCK=true` for blocking mode; Zen's cloud rate limits apply on top with `AIKIDO_TOKEN`. |
| **Cross-site requests** | Strict origin allowlist (`ALLOWED_ORIGINS`, exact match, also on preflights); cookie-carrying writes without an `Origin` are refused; SameSite=Strict cookies; CSP `default-src 'none'`, HSTS, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `Cache-Control: no-store`. |
| **Demo data mixing with real data** | Demo mode runs the station on its own in-memory database with a simulated clock; `/demo/reset` swaps in a fresh one. Production events are never read or written by the demo controls. |

## Voice guest tokens

`POST /intake/guest-token` lets the voice server (HMAC-signed, server-side only) get a guest
token for a conversation it verified: the web guest app handed over its own token, or a phone
caller confirmed the booking reference. It is the one place a non-staff caller obtains a guest
token, so it is narrow: strict schema with exactly two verification kinds (an unconfirmed
phone-number match gets nothing), 1-hour lifetime capped at check-out + 24 h, refused before
check-in − 1 day and after the stay, 20/min per IP, the same guest scope as any guest link
(no staff data, codes only on the guest's screen and never over an unverified line). Each issue
is an insert-only `intake_log` receipt (link id, verification kind, conversation id; never the
token). Residual risk: whoever holds `INTAKE_WEBHOOK_SECRET` can mint guest tokens for current
reservations; that secret already lets its holder open cases and send intents, and must stay on
the voice server (never in a browser, a prompt or a log).

Demo only: `DEMO_CREDENTIALS_FILE` writes the demo staff passwords and TOTP secrets of the
in-memory demo database to a 0600 file for `pnpm e2e`; the env parser refuses it without
`DEMO_MODE` and in production.

## How 2FA works

Staff accounts are provisioned by the seed script (team, role, staffId set server-side; TOTP
enrolled at creation, the secret handed to the operator once). Sign-in: the password step of an
enrolled user returns only a short-lived 2FA challenge, no session; `verify-totp` creates the
session and marks it `mfaVerified`. A not-yet-enrolled user can reach only the 2FA setup and
verify routes (403 `MFA_SETUP_REQUIRED` elsewhere). Every event written for a staff action
records the `sessionId` and `mfaVerified` of that session. Residual risk: whoever knows the
password of a never-enrolled account could enrol their own authenticator; the seed therefore
enrols at creation.

## How the audit trail works

Every state change is an event with the actor type (staff, guest, agent, system, external),
`actorId`, `sessionId`, `mfaVerified` and, when an agent or the system executes something a
person approved, `approvedBy` (the approving human). Policy decisions are events too,
including denials ("the bot tried to grant 40 % and was stopped"). The projector copies the
envelope (never payloads) into `audit_trail`: `GET /audit/tickets/:id`, `/audit/buildings/:id`,
`/audit/people/:staffId` (own trail, or any for leads and seniors). Learning decisions (rule
approvals, autonomy promotions) are on the `policy` stream with the deciding lead. The hash
chain makes silent edits detectable (`GET /audit/chain`).

## Releasing a backup code (Phase 4)

`guest_needs_backup_access` (bot or guest app) becomes a proposal with `release_backup_code`.
The code is released only by the core command `ReleaseBackupCode`, and only when:

1. a person approved it (one tap, Guest Communication);
2. the actor is the verified guest of exactly that reservation (guest token);
3. now is inside the booking window (arrival day 00:00 local time until check-out);
4. the pack's sources agree on the flat's backup code (Lindenhof Studio 11's unit notes and
   knowledge disagree, so nothing is released and a person checks on site);
5. there is something to hand over: the agreed key box code (the backup key, §6.2) and the
   reservation's own smart-lock codes valid now.

`ExecuteAction` cannot release a code. The events carry resource references (`slc-…` ids, or
the source that states the key box code); the API reads the code from the pack for this one
response. Released once; a refusal is recorded once, and `backupCodeReady` uses the same gate,
so the guest app is never told a code is ready when it would be refused.

## Known limits

- One person approves a backup-code release (no four-eyes rule): a lockout at night has one
  person on the phone. The approval, the guest link and the release are each audited.
- The webhook signature covers timestamp and body, not method and path; the replay cache stops
  re-use of a signature on another route.

- One API process: the write lock, SSE bus, webhook replay cache and rate limiter are in
  memory. Scaling out needs shared versions.
- The hash chain cannot by itself detect deleting the newest rows or a full re-chain by someone
  with owner rights: export the chain head regularly and verify against it.
- Free-text names inside guest-written text cannot be detected by the log redactor: guest free
  text is never logged.

## Note on the data pack

`arbio_data/` contains **invented** door codes, key box codes and wifi passwords (it is a
hackathon pack). Secret scanners such as Aikido may report them as findings; they are not real
credentials. Real deployments must keep such values out of the repository.
