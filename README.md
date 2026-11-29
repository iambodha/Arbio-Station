# Arbio Station

**An AI-native operations layer for short-stay hospitality.** Guests report a problem by voice or chat. Station
investigates it against the reservation, the property, past incidents and house policy, then decides what to do.
It executes what it is allowed to, asks a person when it is not, waits for the real-world outcome, and closes the
case only when the problem is verifiably fixed.

Staff stop doing data entry and start supervising. They see a portfolio sheet of every open problem, open a case that
has already been investigated, and approve, correct or take over in one click.

> Built in Berlin for the Arbio hackathon, 28–29 November 2026.
> How Station answers the three challenge layers and the judging criteria: **[docs/CHALLENGE.md](docs/CHALLENGE.md)**.
> Partner integrations: **[Gradium](docs/integrations/GRADIUM.md)** · **[Gemini](docs/integrations/GEMINI.md)** ·
> **[Vonage](docs/integrations/VONAGE.md)**.

---

## Contents

- [The problem](#the-problem)
- [Why Arbio Station matters](#why-arbio-station-matters)
- [What Station does](#what-station-does)
- [The three surfaces](#the-three-surfaces)
- [Architecture](#architecture)
- [Vonage Verify v2 2FA & Video integration](#vonage-verify-v2-2fa--video-integration)
- [Repository map](#repository-map)
- [Core concepts](#core-concepts)
- [Run it locally](#run-it-locally)
- [Try the golden path](#try-the-golden-path)
- [Configuration](#configuration)
- [Quality, safety and honesty guarantees](#quality-safety-and-honesty-guarantees)
- [Testing](#testing)
- [Status: what is live, simulated, or next](#status-what-is-live-simulated-or-next)
- [Further reading](#further-reading)

---

## The problem

A guest's heating fails on a cold Saturday. Today that turns into a message thread, a phone call, a ticket somebody
has to create by hand, a technician somebody has to chase, and a follow-up somebody forgets. The guest repeats
themselves on every channel. The support team spends its time gathering context instead of deciding. Ownership is
unclear, and "resolved" often means "we sent a message", not "the heating works".

The hackathon challenge has three layers:

1. **Solve the guest problem without a person**, end to end, not just answering questions.
2. **Help the person who has to take over**: listen live, suggest what to say, look things up, give tips in the moment.
3. **Manage everything behind the problem**: tickets that know which team still owes work, update themselves when
   something new happens, and make ownership obvious.

Station does all three on **one shared case model**, so the voice agent, the guest app, the staff copilot and the
background worker never disagree about what is going on.

## Why Arbio Station matters

Short-stay hospitality runs on thin margins and fast turnarounds, across many properties at once. Every guest problem
that needs a human costs time. Every problem that falls between teams costs a review. Every "resolved" that wasn't
really resolved costs a refund. Station goes after all three at once: it does the routine work itself, prepares the
judgement calls for people, and keeps track of every problem until it is actually fixed.

### For guests: help that actually fixes things, at any hour

- **Instant, in their language.** Guests speak or type in English, German, French or Italian, at 3 a.m. or during
  check-in rush, and get an answer immediately. No hold music, no "we'll get back to you".
- **One conversation, not five channels.** Voice, chat and the guest app all feed the *same* case (an in-room
  "Hey Arbio" device is designed and next).
  The guest never has to repeat the story.
- **Real outcomes, honestly reported.** Station tells the guest "a technician is booked for 15:00", not just "we got
  your message", and it never claims something happened before it is confirmed.
- **Problems fixed before they are noticed.** Detectors spot a dying lock battery, a cleaning slot that overlaps a
  check-in or a double booking, and open a case before the guest arrives at a locked door.
- **Easy access.** A secure guest link from the team (sign-in with booking reference + last name is on the
  `Yash_Myron` branch).

### For the guest-communication team: supervise, don't search

- **The investigation is already done.** When a case needs a person, it arrives with the reservation, the unit, past
  incidents on the same equipment, vendor reliability and the relevant house policy already gathered and ranked.
- **One-click decisions.** Each approval card shows action, cost, ETA, risk if skipped, evidence and alternatives:
  approve, edit, reject or take over.
- **A copilot on the case.** Ask "why a hotel and not a heater?" and get an answer that cites its sources. Station can
  also draft the guest reply, compare options or chase the vendor.
- **Live help on calls.** When a person takes over a call, Station listens, suggests what to say, flags
  contradictions with the record, and can interpret between languages in real time, so a German-speaking teammate
  can solve an Italian guest's problem by voice.
- **Fewer repetitive tickets.** Wi-Fi passwords, check-out times, parking and "how does the oven work" are answered
  automatically from house knowledge, and never reach the queue.

### For operations and property management: clear ownership, nothing forgotten

- **Every case has an owner and a next step.** The system always knows which team, person, guest or vendor has to
  move next, why, and by when. No case can sit "in progress" with nothing expected to happen.
- **Tickets that update themselves.** New guest messages, device signals and vendor replies attach to the right case,
  re-plan it and adjust its priority. Building-wide issues are linked as one incident instead of ten separate tickets.
- **Follow-up that doesn't depend on memory.** Timers fire when a technician doesn't confirm or a fix isn't verified,
  and Station escalates or tries the alternative route.
- **A portfolio view in one sheet.** Every open problem across every property, with filters for *Needs me*, *AI
  managing*, *Waiting* and *SLA risk*.

### For Arbio as a business

- **Lower cost per resolved problem.** Routine issues are handled end to end, and complex ones arrive
  pre-investigated, so the same team supports more properties without a matching rise in headcount.
- **Fewer refunds and bad reviews.** Faster action, proactive fixes and verified resolution mean fewer guests left in
  the cold and fewer "they said it was fixed" reviews.
- **Consistent, policy-safe decisions.** Spending limits, refund rules and access-code handling are enforced by a
  policy engine, not by whoever is on shift. The AI proposes; policy and people decide.
- **Accountability and auditability.** Every approval, command and automated action lands in a tamper-evident audit
  log that records both the human owner and the AI contributor.
- **It gets better with use.** Verified resolutions and staff corrections become evidence for future cases, so the
  system learns what works for each building and each vendor without ever expanding its own authority.
- **Built to integrate, safe to pilot.** Every external system (PMS, locks, cleaning, vendors, payments) sits behind
  an adapter with simulation, sandbox and live modes, clearly labelled in the UI. Arbio can pilot Station in
  simulation on Monday and switch integrations live one by one.

### What we measure

Station is built to be judged by outcomes, not by message counts. It records the metrics that show whether it is
working:

| Metric | What it proves |
|---|---|
| Verified autonomous resolution rate | Problems fully solved without a person |
| Human-touch rate | How much work is actually taken off staff |
| Time to first meaningful action | Speed of real intervention, not of the first reply |
| False-resolution rate | Cases closed before the problem was really fixed (should be ~0) |
| Duplicate-problem rate | Whether voice, chat and sensors converge on one case |
| Staff correction rate | Where the AI's recommendations still need people |
| Cost per verified resolution | Whether automation is economically worth it |

## What Station does

```text
Guest voice ─┐                       ┌──────────── Station intelligence ───────────┐
Guest chat ──┼─▶ Conversations API ─▶│ correlate → assemble context → plan (Gemini) │
IoT / PMS ───┘   (idempotent turns)  │ policy decides: auto · approval · forbidden  │
                                     └───────────────┬──────────────────────────────┘
                                                     ▼
                       durable jobs ─▶ tools/adapters ─▶ receipts ─▶ verification
                                                     │
                     ┌───────────────────────────────┼───────────────────────────────┐
                     ▼                               ▼                               ▼
             Guest status (safe view)      Staff Operations Sheet          Audit / event chain
                                           + 3-panel Case Workspace
```

1. **Intake.** A guest turn (voice or text) or a device signal arrives. It is persisted once, with an idempotency key,
   before anyone says "received".
2. **Correlation.** Station decides whether this is a new problem, more detail on an existing one, or related to a
   building-wide incident. A lock problem and a heating problem in the same flat stay separate.
3. **Context.** The context assembler pulls the reservation, unit, equipment, verified past resolutions, vendor
   history and current policy. Every item carries provenance and is filtered by visibility before the model sees it.
4. **Plan.** Gemini proposes a typed plan: problem update, evidence needed, proposed actions, follow-ups, confidence
   and the reason a human is needed, if one is. A deterministic rules planner is the guardrail and the fallback.
5. **Authority.** The policy engine, not the model, decides each action: run it automatically, ask for approval, or
   refuse it.
6. **Execution.** Actions run as durable jobs with idempotency keys and timeouts. *Requested* and *confirmed* are
   different events. A timeout is `unknown`, never "success".
7. **Verification.** A case reaches `resolved` only after a verifiable outcome (device telemetry, guest confirmation,
   vendor receipt) or an explicit human override.
8. **Supervision.** Staff see all of it in real time, with the evidence one click away.

## The three surfaces

| Surface | Who | Where | What it does |
|---|---|---|---|
| **Guest app + voice concierge** | Guests | `apps/web` (`/s/:reservationId`), `apps/voice` | Report a problem by voice or chat in EN/DE/FR/IT, follow its status, get house guidance and local recommendations. Voice runs on Gemini Live with Gradium speech recognition as a safety net. |
| **Human handover console** | Guest-communication team | `apps/voice` (human/operator roles) | When a person takes the call: Gradium speech-to-speech interpretation in both directions, a live transcript, and Gemini supervisor guidance (answer / clarify / conflict / wait) with cited house sources, while the call is still going. |
| **Operations Sheet + Case Workspace** | Support / operations staff | `apps/web` (`/staff`) | A spreadsheet of every open problem, then a three-panel workspace per case: ranked evidence, the live case (brief, plan, approval cards, timeline), and a case-bound copilot that uses the same agent and tools as the voice line. |

## Architecture

Four layers, one API, one source of truth (see [ADR 0001](docs/adr/0001-layers-and-authority.md)):

| Layer | Responsibility | Code |
|---|---|---|
| **Experience** | Guest app, voice transport, staff sheet and workspace | `apps/web`, `apps/voice` |
| **Intelligence** | Context assembly, retrieval, LLM planner, copilot, model policy | `apps/api/src/{agent,context,history,llm}` |
| **Operations** | Case and incident state machine, correlation, policy, approvals, durable jobs, tools, verification | `apps/api/src/{cases,correlation,policy,jobs,tools,verification}`, `packages/tickets` |
| **Evidence** | Postgres/PGlite state, event store with a hash-chained audit, imported history, provenance | `apps/api/src/{db,store,audit,data}`, `arbio_data/` |

**Contract first.** Every surface talks to the same typed contract, `packages/contracts`. It uses Zod schemas,
camelCase REST, `{ data, meta }` envelopes, cursor pagination and problem+json errors. The OpenAPI spec is generated
from it: [`docs/api/openapi.yaml`](docs/api/openapi.yaml).

**Key decisions (ADRs):** [layers & authority](docs/adr/0001-layers-and-authority.md) ·
[case vs problem vs incident](docs/adr/0002-case-problem-incident.md) ·
[action lifecycle & receipts](docs/adr/0003-action-lifecycle-and-receipts.md) ·
[durable jobs](docs/adr/0004-durable-jobs.md) · [API conventions](docs/adr/0005-api-conventions.md) ·
[runtime modes](docs/adr/0006-runtime-modes.md).

### Stack

| Area | Choice |
|---|---|
| Language | TypeScript everywhere, pnpm monorepo, Node 24 (22.7+ supported) |
| API | Express 5, Drizzle ORM, PostgreSQL (PGlite in-memory for demo/dev), Better Auth + **Vonage Verify API v2 Email 2FA** (feature-flagged via `VONAGE_2FA_ENABLED`, with local TOTP fallback) |
| Web | React 19, react-router 8, Tailwind 4, Ark design tokens, Vite |
| Voice | Node WebSocket server, Gemini Live (default native audio) + feature-flagged **Gradium Full Voice Pipeline** (Gradium STT → Gemini Flash → Gradium TTS), Gradium S2S human interpretation, **Vonage Video API** rooms & bidirectional Audio Connector |
| AI | Gemini through a provider-agnostic LLM gateway with a per-task model policy (OpenAI optional as fallback) |
| Quality | Vitest, Biome, GitHub Actions CI, a pre-commit gate, Aikido Zen runtime firewall & diff scans on every merge |

## Vonage Verify v2 2FA & Video integration

> **Prize Track — "Lock It Down with 2FA by Vonage":** Arbio Station integrates **two Vonage APIs** (`@vonage/server-sdk` + `@vonage/verify2` with RS256 Application JWT authentication): **Vonage Verify API v2** for production staff two-factor authentication (both sign-in and in-session step-up) and the **Vonage Video API** for live guest ↔ staff handover rooms. Full technical dossier & threat model: **[docs/integrations/VONAGE.md](docs/integrations/VONAGE.md)**.

### Complete 4-Step Vonage Verify v2 Flow (Two Security Triggers)

1. **Trigger (Sign-In + Step-Up):**
   - *Staff Sign-In (`POST /auth/sign-in/email` / `/v1/auth/sign-in/email`):* Validating email + password NEVER issues a session cookie; it sets only a signed `HttpOnly; SameSite=Strict` challenge cookie (`arbio.two_factor`) and advertises `preferredTwoFactorMethod: "vonage_email"` when `VONAGE_2FA_ENABLED=true` — protecting even staff accounts that never enrolled a TOTP authenticator.
   - *In-Session Step-Up (`POST /v1/auth/two-factor/vonage/step-up/send`):* Already MFA-verified staff can re-verify identity from `More tools (⋯) → Vonage Step-Up 2FA` before high-risk operations.
2. **Delivery (`POST https://api.nexmo.com/v2/verify`):**
   - [`vonage-verify.ts`](apps/api/src/auth/vonage-verify.ts) dispatches a 6-digit OTP over Vonage Verify v2's **Email** channel (`Channels.EMAIL`, 5-minute TTL) using asymmetric RS256 Bearer JWT auth.
   - Before resending, Station actively revokes the superseded request via **`DELETE https://api.nexmo.com/v2/verify/{request_id}`** (`vonage.verify2.cancel`), immediately invalidating older emailed codes.
   - Only a privacy-masked destination (`l***n@a***o.com`), cooldown timer, and remaining send count return to the browser — never the PIN or `request_id`.
3. **Verification (`POST https://api.nexmo.com/v2/verify/{request_id}`):**
   - [`vonage-two-factor.ts`](apps/api/src/auth/vonage-two-factor.ts) verifies the HMAC-bound challenge record and constant-time client IP hash, then delegates code verification to `vonage.verify2.checkCode(requestId, code)` with exact status mapping (`200 completed`, `400` wrong code, `404/410` expired/max attempts, `409` conflict, `429` rate limit, `503` outage).
4. **Result (Access Granted or Denied):**
   - *Granted:* Challenge cookie is atomically consumed (single-use), failure counters reset, and Better Auth's `databaseHooks.session.create.before` stamps `mfaVerified = true` on a new SQL session row (`arbio.session_token`) — or mints a 10-minute HMAC-SHA256 signed `arbio.vonage_step_up` cookie for step-up.
   - *Denied:* Zero session issued; wrong attempts increment both the per-code cap (3 attempts → auto-cancel `request_id`) and the shared cross-factor account lockout counter.

### Feature Flag (`VONAGE_2FA_ENABLED`)

- **`VONAGE_2FA_ENABLED=false` (default):** Runs deterministic local TOTP for offline development, CI, and E2E scripts; all four Vonage 2FA routes fail closed (`403 VONAGE_2FA_DISABLED`) with zero external credentials required.
- **`VONAGE_2FA_ENABLED=true`:** Fails fast at boot if `VONAGE_APPLICATION_ID` or `VONAGE_PRIVATE_KEY` / `VONAGE_PRIVATE_KEY_PATH` is missing, switches [StaffApp.tsx](apps/web/src/staff/StaffApp.tsx) automatically to the Vonage Verify Email 2FA screen (retaining TOTP as a secondary fallback when enrolled) with zero `VITE_` client env variables, and supports a non-production-only `VONAGE_2FA_TO_EMAIL` override for testing seeded `@arbio-demo.test` accounts against a real or temporary inbox (strictly rejected when `NODE_ENV=production`).

### Security Hardening & Edge-Case Verification

Every critical 2FA attack vector and operational edge case is mitigated in code and verified by automated regression tests ([`apps/api/test/vonage-2fa.test.ts`](apps/api/test/vonage-2fa.test.ts), [`apps/api/test/auth.test.ts`](apps/api/test/auth.test.ts), [`apps/api/test/v1-routes.test.ts`](apps/api/test/v1-routes.test.ts), [`packages/contracts/test/openapi.test.ts`](packages/contracts/test/openapi.test.ts), and [`apps/web/src/staff/StaffApp.test.tsx`](apps/web/src/staff/StaffApp.test.tsx)):

- **Zero PIN storage & opaque ID isolation:** Vonage owns PIN generation and verification; neither OTP codes nor Vonage `request_id` values are stored in plaintext, echoed to clients, or written to logs.
- **Unbypassable DB-enforced `mfaVerified` gate:** `mfaVerified` is `input: false`, set `true` only by verified 2FA paths in `databaseHooks.session.create.before`, immutable on update, and checked against SQL on every request (`cookieCache: false`). Trusted devices (`trustDevice: true`) are unconditionally refused (`400 TRUST_DEVICE_DISABLED`), and session tokens are stripped from JSON bodies.
- **Cryptographic context binding & anti-hijacking:** Challenge state is keyed by `HMAC-SHA256(BETTER_AUTH_SECRET, flow:key:userId)` and bound to `SHA-256(clientIp)` verified via `crypto.timingSafeEqual`. Cross-user replay or mid-challenge IP switching rejects with `401` and actively cancels the Vonage `request_id`.
- **NIST SP 800-63B cross-factor lockout & credit protection:** Layered per-IP rate limiting (`10/min`), Better Auth burst limiting (`3/10s`), **60-second resend cooldown** (`429 OTP_RESEND_COOLDOWN`), **max 3 sends per login challenge**, **max 3 wrong attempts per PIN**, and **shared cross-factor lockout** (10 consecutive failures across TOTP + Vonage Email lock the account for 15 minutes and block `/send` before spending Vonage credits).
- **Bounded timeouts, key hygiene & strict domain guards:** Every Vonage HTTP call enforces explicit timeouts (`8s` send/check, `5s` cancel) with guaranteed timer cleanup and `503 adapter_unavailable` RFC 9457 errors on outage; PEM file reads reject NUL bytes, restrict filenames to `.key`/`.pem`, use a single TOCTOU-free file descriptor bounded to `<= 16 KiB`, and validate PEM structure before SDK init; all errors pass through [`redactString()`](apps/api/src/logging/redact.ts); RFC 2606/6761 reserved domains (`.test`, `.example`, `.invalid`, `.localhost`) are rejected with `422 UNROUTABLE_RECIPIENT`; and the React 19 UI triggers initial send inside the submit transition so StrictMode never double-sends.
- **Second Vonage API (Video Rooms & Bidirectional Audio Connector):** [`apps/voice/packages/providers/src/vonage.ts`](apps/voice/packages/providers/src/vonage.ts) and [`vonage-audio-bridge.ts`](apps/voice/apps/server/src/vonage-audio-bridge.ts) power routed Vonage Video handover rooms with per-role scoped tokens plus an opt-in (`VONAGE_AUDIO_CONNECTOR_ENABLED=true`) **24 kHz bidirectional raw binary PCM16 Audio Connector bridge** (`connectToWebsocket` + `websocket:clear` barge-in flush) that pairs natively with Gradium ASR/TTS at 24 kHz with zero resampling.
- **Feature-Flagged Full Gradium Voice Concierge (`VOICE_PIPELINE_MODE=gradium`):** While **Gemini Live** stays the zero-regression default on `main`, flipping `VOICE_PIPELINE_MODE=gradium` (or `GRADIUM_VOICE_PIPELINE_ENABLED=true`) activates the complete **Gradium Streaming ASR → Gemini Flash Streaming LLM (with real tool calling) → Incremental `SentenceChunker` → Gradium Streaming TTS (`pcm_24000`)** pipeline ([`gradium-voice.ts`](apps/voice/packages/providers/src/gradium-voice.ts), [`tts.ts`](apps/voice/packages/providers/src/tts.ts)), complete with sub-turn parallel audio streaming, dual-signal barge-in, dynamic multilingual voice switching (`en/de/fr/it`), and full documentation in **[docs/integrations/GRADIUM.md](docs/integrations/GRADIUM.md)**.

## Repository map

```text
apps/
  api/            Hono API: /v1 routes, auth, cases, conversations, agent, jobs, worker
  web/            Guest app (/s/:reservationId) and staff app (/staff)
    src/staff/    Operations Sheet, Case Workspace (evidence | case | copilot), typed API + mock clients
  voice/          Realtime voice: server, web console, providers (Gemini, Gradium, Vonage), runtime, prompts
packages/
  contracts/      Shared Zod contract → OpenAPI. The one language every surface speaks
  tickets/        Event-sourced case core: incidents, cases, subtickets, ownership, priority, detectors
  api-client/     Typed HTTP/SSE client helpers
arbio_data/       Synthetic Arbio dataset: reservations, properties, conversations, repairs, 14 scenarios
docs/
  adr/            Architecture decision records
  api/            Generated OpenAPI spec
  dev/            Golden path (run + exercise end to end)
  integrations/   Gradium, Gemini, Vonage write-ups
  orchestration/  How the multi-agent build was run: briefs, reports, reviews, security gates
  superpowers/    Design specs, plans and approved mockups for the guest and staff UIs
scripts/          dev runner, env check, e2e, demo login
```

## Core concepts

| Concept | Meaning |
|---|---|
| **Conversation / turn** | One guest thread across channels. A turn is one final utterance or message, accepted once per idempotency key. |
| **Problem** | One real-world issue (for example "boiler fault F.28 in Mitte 4B"). One reservation can have several. |
| **Case** | The unit of operational work and accountability for a problem. It has an owner, a state and a next expected event. |
| **Incident** | A shared cause linking several cases (for example the building's hot water is down). It can be linked and unlinked, with an explanation. |
| **Case state** | `new → investigating → executing → waiting → needs_human → verifying → resolved / failed / cancelled` |
| **Action lifecycle** | `proposed → authorized → executing → confirmed / failed / unknown`. Only a provider receipt or an explicit human assertion confirms. |
| **Approval card** | Action, impact, cost, risk if skipped, evidence, policy reason, alternatives, expiry. Approve, edit, reject or take over. |
| **Needs-human reason** | `low_confidence · policy · security · safety · repeated_failure · conflicting_evidence · guest_request · provider_outage` |
| **Evidence** | Any source that informed a decision (telemetry, past case, conversation, vendor, policy, knowledge), with relevance reason, score and an "open original" link. |
| **Runtime mode** | `simulation · sandbox · live`, shown in the UI. Simulated outcomes are badged and never presented as real. |

## Run it locally

Prerequisites: **Node 24.22.3** (see `.nvmrc`; 22.7+ works) and corepack.

```bash
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm check:env        # validates your local configuration
corepack pnpm dev              # API :8787 · voice :3001 · web :5174
```

Environment files are per app. Start from the root `.env.example`:

- `apps/api/.env`: auth secrets, `PORT=8787`, `DEMO_MODE=true`, `ALLOWED_ORIGINS=http://localhost:5174`, and
  `GEMINI_API_KEY` for planning and the copilot. Without a key, the planner runs visibly degraded on `rules@1`.
- `apps/voice/.env.local`: `PORT=3001`, `ARBIO_API_URL=http://127.0.0.1:8787`, `GOOGLE_API_KEY` (Gemini Live),
  `GRADIUM_API_KEY` (transcription and interpretation), and optionally `VONAGE_APPLICATION_ID` +
  `VONAGE_PRIVATE_KEY_PATH`.

Never commit secrets. `.env*` and `.secrets/` are git-ignored, and the voice server reads the Vonage private key from
a file path and never logs it.

### Staff UI without a backend

The staff workspace ships with a typed mock client, so UI work needs no API:

```bash
VITE_STAFF_MOCK=1 corepack pnpm --filter @arbio-station/web dev
# open http://localhost:5174/staff
```

## Try the golden path

Full walkthrough: [`docs/dev/golden-path.md`](docs/dev/golden-path.md).

1. `corepack pnpm demo:login` prints the demo staff password and the current TOTP code. Sign in at
   `http://localhost:5174/staff`.
2. Issue a guest link for a seeded reservation (`POST /guest-links`) and open `/s/<reservationId>#t=<token>`. The
   token travels in the URL fragment (never sent to servers or logs), moves into session storage, and is stripped from
   the address bar.
3. Open **Station** in the guest app and say or type: *"the heating in my apartment is not working and it's freezing"*.
4. Watch the turn reach `POST /v1/conversations/:id/turns`. Station acknowledges only after central accepts it with
   `202`.
5. The case appears in the staff **Operations Sheet** under *Needs me*. Open it: the brief, ranked evidence, plan and
   any approval card are already there. Ask the copilot *"why a hotel?"* and approve, edit or take over.

## Configuration

| Variable | Where | Purpose |
|---|---|---|
| `LLM_PROVIDER` / `LLM_FALLBACK_PROVIDER` | api | `gemini` (default) · `openai` · `none` |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`), `GEMINI_MODEL`, `GEMINI_FAST_MODEL` | api | Central planner, turn interpretation and copilot. Defaults: `gemini-2.5-pro` (reasoning) and `gemini-2.5-flash` (fast). |
| `GOOGLE_API_KEY`, `GEMINI_LIVE_MODEL`, `GEMINI_SUPERVISOR_MODEL`, `GEMINI_DECISION_MODEL`, `GEMINI_VOICE_NAME` | voice | Realtime voice. Defaults: `gemini-3.8-live`, supervisor `gemini-3.5-flash`, voice `Puck`. |
| `GRADIUM_API_KEY`, `GRADIUM_API_URL` | voice | Streaming STT (`/api/speech/asr`), Streaming TTS (`/api/speech/tts`), and native speech-to-speech interpretation (`/api/speech/s2s`). |
| `VOICE_PIPELINE_MODE`, `GRADIUM_VOICE_PIPELINE_ENABLED`, `GRADIUM_LLM_MODEL`, `GRADIUM_VOICE_ID` | voice | Feature flag: `gemini_live` (default) · `gradium` (full **Gradium STT → Gemini Flash → Gradium TTS** voice concierge pipeline). |
| `VONAGE_AUDIO_CONNECTOR_ENABLED`, `VONAGE_AUDIO_CONNECTOR_WS_URL` | voice | Optional (`false` default): enables bidirectional 24 kHz/16 kHz raw PCM16 **Vonage Video Audio Connector** streaming (`/api/vonage/audio/:sessionId`). |
| `VONAGE_2FA_ENABLED` | api | Feature flag: `false` (default, local TOTP demo) · `true` (production **Vonage Verify v2 Email 2FA** for sign-in + step-up). |
| `VONAGE_APPLICATION_ID`, `VONAGE_PRIVATE_KEY_PATH` (or `VONAGE_PRIVATE_KEY`), `VONAGE_VERIFY_BRAND` | api & voice | RS256 Application JWT credentials powering **Vonage Verify API v2** (2FA) and **Vonage Video API** (handover rooms). |
| `VONAGE_2FA_TO_EMAIL` | api | Non-production only (`development`/`test`): routes seeded `@arbio-demo.test` 2FA emails to a real/temp test inbox (refused in `production`). |
| `TAVILY_API_KEY` | voice | Location-aware local search for the concierge. |
| `VITE_STAFF_MOCK=1` | web | Run the staff UI on the typed mock client. |

## Quality, safety and honesty guarantees

These are enforced in code and tests, not just promised:

- **No silent success.** Voice never tells a guest "submitted" unless central persistence returned `202`. Retryable
  failures say "pending" and retry the same turn id.
- **Reasoning is separate from authority.** The LLM proposes; the policy engine decides. Learned staff corrections
  change ranking, never permissions.
- **Receipts, not intentions.** `action_requested ≠ action_confirmed`. A timeout is `execution_unknown`, and unknown
  outcomes are queried before any retry.
- **Idempotency everywhere.** Turns, approvals, commands and tool jobs carry idempotency keys, so a double-click or a
  replay produces one effect.
- **Simulation is labelled.** Runtime and adapter modes are visible, with `SIMULATED` badges on approvals and receipts.
  Nothing falls back from live to fake.
- **Least data.** Access codes never reach the model, the UI or the search index. Guest PII is minimised. Evidence is
  visibility-filtered before context assembly. The guest API has its own safe projection of each case.
- **Accountability.** Staff authenticate with a password plus mandatory 2FA (**Vonage Verify v2 Email OTP** when `VONAGE_2FA_ENABLED=true`, or local TOTP fallback) with zero PIN storage, IP-bound single-use challenges, active OTP revocation on resend, and cross-factor lockout. Every approval, command and tool call lands in an append-only, hash-chained audit log, with the human owner and the agent contributor recorded separately.
- **Security gate.** Every merge into `main` went through cross-vendor code review and an Aikido diff scan with no new
  finding scored ≥ 70 ([`docs/orchestration`](docs/orchestration/README.md)).

## Testing

```bash
corepack pnpm check     # typecheck + lint + all unit/integration tests across the monorepo
corepack pnpm verify    # scripts check + build + check
corepack pnpm e2e       # end-to-end scenario against the API
```

On `main` (29 Nov 2026), **1,616 tests in 211 files pass** (1 skipped):

| Package | Files | Tests |
|---|---:|---:|
| `apps/api` | 68 | 573 |
| `apps/voice` | 47 | 392 |
| `packages/tickets` | 40 | 310 |
| `apps/web` (guest + staff) | 51 | 302 |
| `packages/contracts` | 4 | 34 |
| `packages/api-client` | 1 | 5 |

The suite spans the case core, API, contracts, voice runtime and providers, and the guest and staff UIs. It includes
golden-path, idempotency/replay, distinct-problem correlation, honest-ACK and approval-flow tests. The pre-commit hook
runs `pnpm check`, and CI runs it on every push.

## Status: what is live, simulated, or next

| Area | Status |
|---|---|
| Case core, correlation, policy, approvals, durable jobs, verification, audit | Implemented and tested |
| Gemini planner, interpreter and copilot (central) | Live when `GEMINI_API_KEY` is set; degraded `rules@1` fallback otherwise |
| Voice concierge (Gemini Live) with Gradium STT safety net; Gradium S2S interpretation for humans | Live with keys |
| Staff Operations Sheet + Case Workspace | Wired to `/v1`; mock mode for UI work |
| Guest portal on `/v1` | Implemented |
| External adapters (PMS, smart locks, vendors, payments) | **Simulated**, behind the adapter registry, and badged in the UI. Real providers need credentials and authorization. |
| Vonage (**Verify API v2** + **Video API**) | **Implemented & verified.** Production-hardened **Vonage Verify v2 Email 2FA** (staff sign-in + in-session step-up, feature-flagged via `VONAGE_2FA_ENABLED`) and **Vonage Video** handover rooms with dedicated unit, security-integration, OpenAPI contract, and React UI test coverage: see [docs/integrations/VONAGE.md](docs/integrations/VONAGE.md). |

## Further reading

- [docs/CHALLENGE.md](docs/CHALLENGE.md): how Station answers the three layers, plus technical complexity, UX,
  creativity and "would we use it on Monday".
- [docs/integrations/GRADIUM.md](docs/integrations/GRADIUM.md) · [GEMINI.md](docs/integrations/GEMINI.md) ·
  [VONAGE.md](docs/integrations/VONAGE.md)
- [docs/dev/golden-path.md](docs/dev/golden-path.md): run and exercise the full chain
- [docs/architecture/ownership.md](docs/architecture/ownership.md): module ownership and public interfaces
- [docs/orchestration/](docs/orchestration/README.md): how the multi-agent build was planned, reviewed and gated
