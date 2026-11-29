# Vonage integration: Verify v2 email 2FA and video rooms
> **Implementation status:** Verify v2 email 2FA and the optional Video Audio Connector are implemented, feature-flagged and covered by injected tests. A test pass does not prove a live email delivery or bridged call. With `VONAGE_2FA_ENABLED` unset/false, staff use local TOTP; that flow is not a live Vonage verification. Record real delivery, code verification and the result before claiming a live Verify demonstration.
>
> **Demo boundaries:** Video handover rooms and Verify email challenges are separate capabilities. The audio bridge requires `VONAGE_AUDIO_CONNECTOR_ENABLED=true`, a public secure `VONAGE_AUDIO_CONNECTOR_WS_URL`, and a configured room. See the [voice README](../../apps/voice/README.md), [Gradium engine notes](GRADIUM.md) and [judging evidence](../CHALLENGE.md).

> **Track: "Lock It Down with 2FA by Vonage"**
> *Add a working two-factor authentication (2FA) flow to your app using one or more Vonage APIs. Your 2FA must verify a user's identity beyond just a password — with a trigger, a delivery step, a verification step, and a result.*

Arbio Station integrates **two Vonage APIs** under one unified RS256 Application JWT identity (`VONAGE_APPLICATION_ID` + RSA private key):

| Vonage Product | Role in Arbio Station | Implementation | Status |
|---|---|---|---|
| **Vonage Verify API v2** (`@vonage/server-sdk` + `@vonage/verify2`) | **Staff Sign-In 2FA & In-Session Step-Up 2FA** (Email OTP via `POST /v2/verify`, `POST /v2/verify/{request_id}`, `DELETE /v2/verify/{request_id}`) | [`apps/api/src/auth/vonage-verify.ts`](../../apps/api/src/auth/vonage-verify.ts), [`vonage-two-factor.ts`](../../apps/api/src/auth/vonage-two-factor.ts), [`better-auth.ts`](../../apps/api/src/auth/better-auth.ts), [`StaffApp.tsx`](../../apps/web/src/staff/StaffApp.tsx) | **Implemented, Flagged & Tested** |
| **Vonage Video API** (`@vonage/server-sdk` + `@opentok/client`) | **Live Guest ↔ Staff Human Handover Rooms** (per-role scoped short-lived tokens, never written to transcripts or exports) | [`apps/voice/packages/providers/src/vonage.ts`](../../apps/voice/packages/providers/src/vonage.ts) | **Implemented & Tested** |

---

## 1. Complete 4-Step Track Architecture (Two Independent Triggers)

Unlike minimal 2FA demos that generate codes locally or only cover a single login screen, Station delegates **both cryptographic PIN generation and verification** to **Vonage Verify API v2** across **two real security triggers** and enforces every session gate at the database layer:

| Required Step | Trigger 1: Staff Sign-In 2FA | Trigger 2: In-Session Step-Up 2FA |
|---|---|---|
| **1. Trigger** | Staff submits email + password at `/staff` (`POST /auth/sign-in/email` or `POST /v1/auth/sign-in/email`). Password check succeeds, **no session cookie is issued**, and only a signed `HttpOnly; SameSite=Strict` challenge cookie (`arbio.two_factor`) is returned with `preferredTwoFactorMethod: "vonage_email"`. Even accounts with no TOTP QR enrolled are forced into this gate when `VONAGE_2FA_ENABLED=true`. | An already MFA-verified staff member clicks **More tools (`⋯`) → Vonage Step-Up 2FA → Re-verify identity via email** (`POST /auth/two-factor/vonage/step-up/send` or `/v1/auth/two-factor/vonage/step-up/send`) before high-risk operations. |
| **2. Delivery (Vonage API)** | `POST /auth/two-factor/vonage/send` resolves the user strictly from the signed challenge cookie, checks lockout + 60s cooldown + 3-send cap, actively revokes any prior `request_id` (`DELETE /v2/verify/{id}`), and calls **Vonage Verify v2 `POST https://api.nexmo.com/v2/verify`** (`Channels.EMAIL`, 6-digit PIN, 300s timeout). Returns only a privacy-masked email (`l***n@a***o.com`) — never the PIN or `request_id`. | `POST /auth/two-factor/vonage/step-up/send` verifies `session.mfaVerified === true`, applies identical cooldown/lockout/revocation guards, and dispatches a fresh 6-digit OTP email through **Vonage Verify v2 `POST /v2/verify`**. |
| **3. Verification (Vonage API)** | Staff enters the 6-digit code in `StaffApp.tsx` (`POST /auth/two-factor/vonage/verify`). Server validates the HMAC-bound challenge record, verifies client IP binding in constant time, and calls **Vonage Verify v2 `POST https://api.nexmo.com/v2/verify/{request_id}`** (`checkCode`). | Staff enters the 6-digit code (`POST /auth/two-factor/vonage/step-up/verify`). Server validates `(sessionId, userId, ipHash)` binding and calls **Vonage Verify v2 `POST /v2/verify/{request_id}`**. |
| **4. Result (Grant / Deny)** | **Granted (`200`):** Single-use challenge cookie is atomically consumed, failure counter resets, and Better Auth's `databaseHooks.session.create.before` stamps `mfaVerified = true` on the new SQL session row (`arbio.session_token`, `HttpOnly; SameSite=Strict`, `__Secure-` in prod). Access to `/staff` and `/v1/*` opens.<br>**Denied (`401`/`429`):** Zero session created, per-PIN attempt counter incremented (auto-cancels Vonage `request_id` at 3 wrong attempts), and shared cross-factor lockout triggers at 10 consecutive failures. | **Granted (`200`):** Mints a 10-minute **HMAC-SHA256 signed** `HttpOnly; SameSite=Strict` step-up cookie (`arbio.vonage_step_up`) bound to `(sessionId, userId, verifiedAtMs, expiresAtMs)` and displays a live verified badge in the UI.<br>**Denied (`401`/`429`):** No grant issued; attempt and lockout counters updated identically. |

### End-to-End Request Flow

```text
Staff Browser (/staff)                Arbio Station API (Express 5 + Better Auth)             Vonage Verify API v2
──────────────────────                ───────────────────────────────────────────             ────────────────────
POST /auth/sign-in/email ──────────▶  Verify password (Argon2/scrypt)
                                      Delete temp session; set signed HttpOnly
                                      arbio.two_factor cookie (NO session_token)
◀── 200 { twoFactorRedirect: true,
          preferredTwoFactorMethod: "vonage_email" }

POST /auth/two-factor/vonage/send ──▶ Verify arbio.two_factor + lockout + 60s cooldown
                                      Cancel superseded request_id (if resending) ──────────▶ DELETE /v2/verify/{prev}
                                      Dispatch 6-digit Email OTP (RS256 Bearer JWT) ────────▶ POST   /v2/verify
                                                                                              ◀── 202 { request_id }
                                      Store HMAC-bound metadata (ZERO PIN stored)
◀── 200 { sent: true, maskedTo: "l***n@a***o.com", resendAfterSeconds: 60 }

[User receives Vonage OTP email and enters 6-digit code]

POST /auth/two-factor/vonage/verify ▶ Verify arbio.two_factor + IP hash (timingSafeEqual)
  { code: "123456" }                  Verify code with Vonage (8s bounded timeout) ─────────▶ POST   /v2/verify/{id}
                                                                                              ◀── 200 { status: "completed" }
                                      Consume challenge cookie (single-use)
                                      Create SQL session with mfaVerified = true
                                      Reset lockout counter; strip token from JSON
◀── 200 { user } + Set-Cookie: arbio.session_token (HttpOnly; SameSite=Strict)
```

---

## 2. Feature Flag Architecture (`VONAGE_2FA_ENABLED`)

To keep offline development, CI, and deterministic E2E testing fast and dependency-free while enabling production Vonage Email 2FA with a single switch, the integration is controlled by **`VONAGE_2FA_ENABLED`** (`apps/api/src/env.ts`):

| Mode | Configuration | Behavior |
|---|---|---|
| **Local Demo / Testing (default)** | `VONAGE_2FA_ENABLED=false` (or unset) | Deterministic local TOTP runs with zero external network calls (`twoFactorMethods: ["totp"]`). All four Vonage 2FA endpoints fail closed (`403 VONAGE_2FA_DISABLED`). Zero Vonage credentials required to boot or run `pnpm check` / `pnpm e2e`. |
| **Vonage Production 2FA** | `VONAGE_2FA_ENABLED=true` + `VONAGE_APPLICATION_ID` + `VONAGE_PRIVATE_KEY_PATH` (or `VONAGE_PRIVATE_KEY`) | Startup validation fails fast (`EnvError`) if credentials are missing. `POST /auth/sign-in/email` advertises `preferredTwoFactorMethod: "vonage_email"` and `StaffApp.tsx` automatically renders the Vonage Verify Email 2FA flow + in-session Step-Up 2FA tool — with **zero** `VITE_` client env variables needed. |
| **Non-Prod Live Test Inbox** | Add `VONAGE_2FA_TO_EMAIL=<real-or-temp-email>` in `development`/`test` | Routes Vonage Verify v2 OTP emails for seeded `@arbio-demo.test` staff accounts to a real or temporary test inbox so live Vonage delivery can be exercised end-to-end. **Explicitly blocked by `loadEnv()` when `NODE_ENV=production`** so a test override can never leak into production. |

---

## 3. Defense-in-Depth Security & Threat Model Matrix

Every security invariant below is enforced in code and backed by automated regression tests in [`apps/api/test/vonage-2fa.test.ts`](../../apps/api/test/vonage-2fa.test.ts), [`apps/api/test/auth.test.ts`](../../apps/api/test/auth.test.ts), [`apps/api/test/v1-routes.test.ts`](../../apps/api/test/v1-routes.test.ts), [`packages/contracts/test/openapi.test.ts`](../../packages/contracts/test/openapi.test.ts), and [`apps/web/src/staff/StaffApp.test.tsx`](../../apps/web/src/staff/StaffApp.test.tsx):

| Threat / Edge Case | Defense Implemented | Source Code Reference | Verified By Test |
|---|---|---|---|
| **Database compromise leaking live OTPs** | **Zero PIN storage:** Vonage Verify v2 generates and checks the 6-digit PIN; `auth_verification` holds only HMAC-keyed metadata (`requestId`, `ipHash`, counters). | `vonage-verify.ts` (`sendEmailOtp`, `checkCode`) & `vonage-two-factor.ts` | `vonage-2fa.test.ts` (*zero PIN storage in DB, response & logs*) |
| **MFA bypass via direct session creation or field tampering** | `auth_session.mfaVerified` has `input: false`; `databaseHooks.session.create.before` sets `true` ONLY on `/two-factor/verify-totp` or (when flagged) `/two-factor/vonage/verify`; `update.before` refuses modifying `mfaVerified`; `cookieCache` is off. | `better-auth.ts` (`databaseHooks.session`) & `staff.ts` (`resolveStaffIdentity`) | `auth.test.ts` (*nothing can flip mfaVerified*) & `vonage-2fa.test.ts` |
| **Bypass via "trust this device" or 2FA disable routes** | `trustDevice: true` is unconditionally rejected (`400 TRUST_DEVICE_DISABLED`); `/two-factor/disable`, `/verify-backup-code`, `/sign-up/email` are unrouted (`404`). | `better-auth.ts`, `vonage-two-factor.ts` (`refuseTrustDevice`), `routes.ts` (`AUTH_ROUTES`) | `auth.test.ts` & `vonage-2fa.test.ts` (*rejects trustDevice*) |
| **Un-enrolled staff account slipping past 2FA** | When `VONAGE_2FA_ENABLED=true`, even staff accounts with `twoFactorEnabled=false` have their pre-MFA session deleted on `/sign-in/email` and are forced through Vonage Email 2FA. | `vonage-two-factor.ts` (`hooks.after` on `/sign-in/email`) | `vonage-2fa.test.ts` (*protects non-TOTP-enrolled staff accounts*) |
| **Replay of captured challenge cookie or OTP** | `arbio.two_factor` challenge is atomically consumed via `consumeVerificationValue()` on success and expired (`Max-Age=0`); replaying returns `401`. | `vonage-two-factor.ts` (`verifyVonageTwoFactor`) | `vonage-2fa.test.ts` (*single-use challenge replay returns 401*) |
| **Cross-user challenge substitution / IDOR** | Challenge state keys are derived via `HMAC-SHA256(BETTER_AUTH_SECRET, flow:key:userId)` and `requestId` is never sent to or accepted from browsers. | `vonage-two-factor.ts` (`challengeStateId`) | `vonage-2fa.test.ts` (*cross-user isolation returns 401*) |
| **Mid-challenge network / session hijacking** | Server binds `SHA-256(clientIp)` (from server-resolved IP header, stripped from client headers) and verifies with `crypto.timingSafeEqual`; mismatch immediately cancels the Vonage `request_id` (`401 CHALLENGE_CONTEXT_MISMATCH`). | `vonage-two-factor.ts` (`ipHashOf`, `timingSafeStringEqual`) & `routes.ts` | `vonage-2fa.test.ts` (*client IP switching cancels request_id*) |
| **Stale OTP lingering after resend** | Every resend actively calls `DELETE /v2/verify/{previousRequestId}` (`vonage.verify2.cancel`) before dispatching a replacement code. | `vonage-two-factor.ts` (`sendOtpForTarget`) & `vonage-verify.ts` (`cancel`) | `vonage-2fa.test.ts` (*cancels superseded request_id; old code fails*) |
| **OTP bombing / Vonage API credit exhaustion** | Multi-layer throttling: Express IP limiter (`10/min`), Better Auth `/two-factor/*` burst limiter (`3/10s`), server-enforced **60s resend cooldown** (`429 OTP_RESEND_COOLDOWN`), and **max 3 sends per login challenge** (`429 TOO_MANY_OTP_REQUESTS`). | `rate-limit.ts`, `app.ts`, `vonage-two-factor.ts` (`sendOtpForTarget`) | `vonage-2fa.test.ts` (*cooldown + max sends cap*) & `rate-limit.test.ts` |
| **Brute-force guessing across factors** | Max **3 wrong attempts per Vonage PIN** (auto-cancels `request_id`) + **shared NIST SP 800-63B account lockout** in `auth_two_factor`: 10 consecutive failures across TOTP + Vonage Email lock the account for 15 minutes and block `/send` before spending credits (`429 ACCOUNT_TEMPORARILY_LOCKED`). | `vonage-two-factor.ts` (`assertNotLocked`, `recordFailure`, `resetFailures`) | `vonage-2fa.test.ts` (*3 Vonage + 7 TOTP = 10 → 429 locked*) |
| **Upstream Vonage timeout / worker starvation** | Every SDK call is wrapped in `withTimeout` (`8s` send/check, `5s` cancel) with guaranteed timer cleanup; hangs map cleanly to `503 ADAPTER_UNAVAILABLE` (`adapter_unavailable` RFC 9457 `problem+json`). | `vonage-verify.ts` (`withTimeout`, `createVonageVerifyClient`) | `vonage-2fa.test.ts` (*timeouts on send, check, cancel + 503 mapping*) |
| **Private key & PII exposure** | NUL-byte rejection, `.key`/`.pem` filename allowlist, TOCTOU-free single-fd reads (`<= 16 KiB`), strict PEM header validation, `redactString()` scrubbing on every provider error and log line, privacy-masked UI email (`l***n@a***o.com`), and session token stripping in JSON responses. | `vonage-verify.ts` (`loadVonagePrivateKey`, `maskEmail`), `logging/redact.ts`, `routes.ts` (`stripTokens`) | `vonage-2fa.test.ts` (*PEM/filename checks, email redaction, token stripped*) |
| **Accidental production override or unroutable `.test` send** | `loadEnv()` refuses `VONAGE_2FA_TO_EMAIL` in `NODE_ENV=production`; `resolveVonageRecipientEmail()` rejects RFC 2606/6761 domains (`.test`, `.example`, `.invalid`, `.localhost`) with `422 UNROUTABLE_RECIPIENT`. | `env.ts` & `vonage-verify.ts` (`resolveVonageRecipientEmail`) | `vonage-2fa.test.ts` (*production override blocked + 422 unroutable*) |
| **React 19 StrictMode double-send** | Initial `sendVonageOtp()` executes inside the login form transition handler (never in a mount `useEffect`), preventing duplicate OTP emails and false cooldown errors. | `apps/web/src/staff/StaffApp.tsx` (`Login.submit`) | `StaffApp.test.tsx` (*`sendVonageOtp` called exactly once*) |

---

## 4. API & OpenAPI 3.1 Contract Reference

All four Vonage 2FA operations are first-class entries in [`packages/contracts/src/api/operations.ts`](../../packages/contracts/src/api/operations.ts) and [`docs/api/openapi.yaml`](../../docs/api/openapi.yaml), mounted on both `/auth/*` and `/v1/auth/*` (returning RFC 9457 `application/problem+json` on `/v1`):

| Operation ID | Endpoint | Auth / Cookie | Purpose |
|---|---|---|---|
| `sendVonageTwoFactor` | `POST /v1/auth/two-factor/vonage/send` (and `/auth/...`) | `twoFactorChallenge` (`arbio.two_factor`) | Dispatches 6-digit Vonage Verify v2 Email OTP; cancels prior `request_id`; enforces 60s cooldown & 3-send cap |
| `verifyVonageTwoFactor` | `POST /v1/auth/two-factor/vonage/verify` (and `/auth/...`) | `twoFactorChallenge` (`arbio.two_factor`) | Checks 6-digit code against Vonage Verify v2; consumes challenge cookie; issues `mfaVerified: true` session cookie |
| `sendVonageStepUp` | `POST /v1/auth/two-factor/vonage/step-up/send` (and `/auth/...`) | `staffSession` (`mfaVerified === true`) | Triggers in-session step-up Vonage Verify v2 Email OTP for sensitive actions |
| `verifyVonageStepUp` | `POST /v1/auth/two-factor/vonage/step-up/verify` (and `/auth/...`) | `staffSession` (`mfaVerified === true`) | Verifies step-up code via Vonage Verify v2; mints 10-minute HMAC-signed `arbio.vonage_step_up` cookie |

---

## 5. Second Vonage API: Vonage Video Rooms & Bidirectional Audio Connector (`apps/voice`)

In addition to **Verify API v2**, Station integrates the **Vonage Video API** (`apps/voice/packages/providers/src/vonage.ts` and `apps/voice/apps/server/src/vonage-audio-bridge.ts`) for both live guest ↔ staff handover rooms and high-efficiency server-to-server AI audio streaming:

- **Routed Audio Rooms & Scoped Tokens:** `createVonageRoom(config)` creates routed Vonage Video sessions via `@vonage/server-sdk` (manual archiving, no silent recording); `createVonageToken(config, sessionId, role)` mints 1-hour tokens scoped strictly to `{ role }` (`publisher` for `guest`/`human`, `moderator` for `operator`), issued only over authenticated WebSockets and never written to transcripts or exports.
- **Bidirectional 24 kHz Audio Connector Bridge (Feature-Flagged via `VONAGE_AUDIO_CONNECTOR_ENABLED`):**
  - `connectVonageAudioStream()` & `disconnectVonageAudioStream()` invoke `@vonage/server-sdk`'s `video.connectToWebsocket` / `video.disconnectWebsocket` with SSRF-validated `wss://` endpoints, `8s`/`5s` bounded timeouts, and native **24,000 Hz bidirectional PCM16** (`AudioRate['24KHZ']`) matching Gradium ASR and Gradium TTS (`pcm_24000`) with **zero sample-rate conversion**.
  - [`VonageAudioBridge`](../../apps/voice/apps/server/src/vonage-audio-bridge.ts) (`/api/vonage/audio/:sessionId`) verifies a per-session 256-bit random capability token (`x-vonage-bridge-token`) using SHA-256 + `crypto.timingSafeEqual`, coalesces four 20 ms inbound raw binary PCM16 frames (960 B × 4 = 3,840 B) into Gradium's exact 80 ms frame cadence, paces outbound synthesized audio back as 20 ms binary frames (auto-resampling cleanly if Vonage negotiates 16 kHz), and emits Vonage's `{"event":"websocket:clear"}` control frame immediately on barge-in or AI → human handover.
  - Defaults to `VONAGE_AUDIO_CONNECTOR_ENABLED=false` so standard browser room transport (`VonageOriginals`) and local WebRTC fallback remain 100% untouched unless explicitly enabled.

---

## 6. Environment Configuration & Live Verification Runbook

### Environment Variables (`apps/api/.env`)

```dotenv
# Feature flag: false = local TOTP demo (default); true = Vonage Verify v2 Email 2FA
VONAGE_2FA_ENABLED=true

# Vonage Application credentials (RS256 Bearer JWT auth — shared with Vonage Video)
VONAGE_APPLICATION_ID=<your-vonage-application-uuid>
VONAGE_PRIVATE_KEY_PATH=../voice/.secrets/vonage.key
# Or inline PEM for cloud secret managers:
# VONAGE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"

# Optional brand name shown in Vonage Verify emails (max 18 chars; default: "Arbio Station")
VONAGE_VERIFY_BRAND=Arbio Station

# Non-production ONLY: route seeded @arbio-demo.test staff 2FA emails to a real/temp test inbox
VONAGE_2FA_TO_EMAIL=your-test-inbox@example.com
```

### Running Automated Verification

```bash
# 1. OpenAPI contract parity & Zod schema tests (34 tests)
pnpm --filter @arbio-station/contracts test

# 2. Vonage Verify v2 security suite + Better Auth MFA + /v1 OpenAPI route matrix
pnpm --filter @arbio-station/api exec vitest run \
  test/vonage-2fa.test.ts test/auth.test.ts test/v1-routes.test.ts test/rate-limit.test.ts

# 3. Staff UI Vonage Email 2FA + Step-Up React tests
pnpm --filter @arbio-station/web exec vitest run src/staff/StaffApp.test.tsx

# 4. Full monorepo typecheck, lint & test suite
pnpm check
```
