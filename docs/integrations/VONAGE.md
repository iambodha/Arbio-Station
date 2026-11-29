# Vonage integration

> Track: **Add a working two-factor authentication (2FA) flow using one or more Vonage APIs.** It needs a trigger, a
> delivery step (OTP sent via a Vonage API), a verification step, and a result (access granted or denied).

## Status at a glance

| Item | Status |
|---|---|
| Vonage **Video** API: rooms for guest ↔ staff handover calls | **Implemented** (`apps/voice`) |
| Staff 2FA (password + second factor) | **Implemented** with TOTP (authenticator app) through Better Auth |
| 2FA whose **OTP delivery uses a Vonage API** (Verify / SMS) | **Not implemented yet**. See [the plan below](#plan-vonage-verify-as-the-second-factor). |

We would rather say this plainly than overclaim. Station already has a working 2FA flow with all four steps, but its
delivery step is an authenticator app, not Vonage. Vonage is in the product today as the video transport for human
handover calls.

---

## What exists today

### 1. Vonage Video rooms for human handover (`apps/voice/packages/providers/src/vonage.ts`)

When a guest-communication teammate takes over a call, the session can run over a **Vonage Video room** instead of a
local WebRTC connection (`transport: 'vonage'` on session creation):

- `createVonageRoom(config)` creates a Vonage Video session using `@vonage/server-sdk`.
- `createVonageToken(config, sessionId, role)` mints a **short-lived token scoped to that session and role**
  (`guest`, `human`, `operator`). Connection metadata carries only the role, never secrets or private guidance.
- The browser joins with `@opentok/client`. Raw microphone frames still stream over the authenticated application
  WebSocket to the server-side Gradium and Gemini workers, so transcription, interpretation and supervision work
  identically on either transport.
- Room credentials are issued **only over the authenticated socket** and never written to exports or transcripts
  (tested: *"issues per-role Vonage room credentials only over the authenticated socket, never into exports"*).
- If Vonage is requested but not configured, the session falls back to the local transport **with a visible notice**,
  never silently (tested: *"falls back honestly when Vonage is requested but unconfigured"*). A hanging token call
  cannot strand a socket in `authenticating`.
- The private key is read from `VONAGE_PRIVATE_KEY_PATH` (bounded read, never logged, `.secrets/` git-ignored).

| Variable | Purpose |
|---|---|
| `VONAGE_APPLICATION_ID` | Vonage Video application id |
| `VONAGE_PRIVATE_KEY_PATH` | Path to the application's private key file |

### 2. Staff 2FA today (TOTP)

| 2FA step | Today in Station |
|---|---|
| **Trigger** | Staff sign-in at `/staff` (`POST /auth/sign-in/email`). Every staff account is required to have a second factor (`MFA_SETUP_REQUIRED` otherwise). |
| **Delivery** | The code comes from the user's authenticator app (TOTP). **Not a Vonage API.** |
| **Verification** | `POST /auth/two-factor/verify-totp` checks the code. |
| **Result** | Success issues the session cookie and opens the Operations Sheet. Failure keeps the user on the code screen; repeated failures are rate-limited (`429`). |

Code: `apps/api/src/auth/{better-auth,routes,provision}.ts` and `apps/web/src/staff/StaffApp.tsx` (login, TOTP and
MFA-setup screens).

## Plan: Vonage Verify as the second factor

The cleanest way to meet the Vonage track is to add **Vonage Verify (v2)** as a second-factor method next to TOTP,
for staff sign-in and for high-risk account changes:

| 2FA step | Implementation |
|---|---|
| **Trigger** | (a) staff sign-in after the password, and (b) step-up re-verification before sensitive actions (approving a refund above the cap, changing recovery contacts) |
| **Delivery** | `POST https://api.nexmo.com/v2/verify` with the staff member's verified phone number, workflow `sms` (fallback `voice`). Store only the returned `request_id`, never the code. |
| **Verification** | `POST /v2/verify/{request_id}` with the code the user typed. Map `200` to success; map `400`/`409`/`410`/`429` to precise UI messages (wrong code, expired, too many attempts). |
| **Result** | On success, issue the Better Auth session (or the step-up grant) and write an audit event. On failure, deny and audit. Rate limits stay in place. |

Where it would live:

- `apps/api/src/auth/vonage-verify.ts`: a small client using `@vonage/server-sdk`, which is already a dependency of the
  voice app.
- Better Auth's two-factor plugin already supports OTP-style factors, so the API exposes `send-otp` / `verify-otp`
  through the same `/auth/two-factor/*` routes.
- `StaffApp.tsx`: on the code screen, a choice between "Authenticator app" and "Text me a code".
- Env: `VONAGE_API_KEY`, `VONAGE_API_SECRET` (or the application id and key), server side only.
- Tests: a fake Verify client covering success, wrong code, expiry and rate limit, plus an audit-event assertion.

**Effort estimate:** small. The trigger, verification screen, session issuing, rate limiting and audit already exist;
only the delivery and verification calls change.
