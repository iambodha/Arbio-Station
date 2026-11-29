# Arbio Station

**A voice-first, agentic operations system for hospitality: from the guest's problem to a verified fix.**

A guest, a reservation, a house guide, a maintenance job and a message thread often describe the same problem in different places. Arbio Station connects them into one case with evidence, an owner, a next step and a record of what actually happened.

Guests speak to Station in the apartment or open their guest app. Staff supervise the same case from an operations workspace. The AI investigates and proposes actions; policy determines what may run; people approve the judgement calls; receipts and verification determine when the work is done.

**Built for the Big Berlin Hack, 28–29 November 2026 · Arbio: “From Guest Problem to Fixed.”**

[Hardware demo](docs/media/hardware-demo.mp4) · [Judging criteria](docs/CHALLENGE.md) · [Run locally](#run-locally) · [Architecture](#how-the-agentic-system-works) · [API reference](docs/api/openapi.yaml)

<a href="docs/media/hardware-demo.mp4"><img src="docs/media/hardware-demo.gif" alt="Arbio Station hardware prototype on the workbench, showing a guest card interaction and display feedback" width="720" /></a>

*The team's physical Station prototype. [Watch the supplied hardware video with sound](docs/media/hardware-demo.mp4).*

## Why this matters

When heating fails, answering the guest is only the beginning. Someone still has to identify the apartment, check previous faults, choose a repair route, involve the right team, follow up and establish whether the room is warm again.

Station makes that work explicit:

- **For guests:** voice and chat tied to their stay, clear issue progress, house guidance, and a route to human help.
- **For staff:** the reservation, relevant history and proposed next steps gathered into one workspace, with approval, correction and takeover controls.
- **For operations:** ownership, due times, follow-ups and provider outcomes attached to the case instead of scattered across messages.
- **For the business:** a practical route to fewer manual handoffs and more consistent service. These are intended benefits; this prototype does not claim measured cost savings or a production autonomous-resolution rate.

## The hardware brings Station into the apartment

The **API-connected hardware prototype** is a central part of the team's build. It gives guests a physical point of contact: a small station with a display, voice interaction and an NFC card reader. A guest can present a card as part of the checkout interaction and receive feedback on the device.

The device follows the same modular boundary as the other interfaces: **hardware interaction → authenticated API event → central workflow → guest/device feedback**. Case logic stays in the backend, so a reader, enclosure, screen or audio module can be replaced without rewriting the agent or the operations system.

| Module | Role |
|---|---|
| **M5Stack CoreS3 / ESP32-S3** | The station described in the hardware brief: Wi-Fi, touchscreen, microphones and speaker |
| **NFC / RFID reader** | Physical guest-card interaction for the checkout prototype and key-related workflows |
| **Screen and voice feedback** | Acknowledgement, prompts and a visible interaction state |
| **Device/API adapter** | Connects a device identity and its authorised reservation scope to central intake |
| **Optional sensors** | An expansion point for room-comfort and equipment signals; deployment depends on the attached modules |

<img src="docs/media/hardware-checkout.jpg" alt="Arbio Station prototype with its guest checkout card and display confirmation" width="640" />

**Repository boundary:** the hardware integration and NFC checkout prototype are team-provided capabilities. Main contains the server contracts and intake infrastructure; the device firmware and complete firmware flashing instructions are not checked into this repository. NFC card identity alone is not an authentication credential. See the [hardware README](docs/hardware/README.md) for the prototype, API mapping, trust boundary and integration checklist.

## How the agentic system works

Station connects fragmented information and work through a persistent operational loop:

```mermaid
flowchart TD
    H["Apartment hardware / NFC gateway"] --> I["Authenticated intake"]
    G["Guest voice or chat"] --> C["Central conversation and final turns"]
    I --> O["Correlate problem and case"]
    C --> O
    O --> E["Assemble stay, equipment, history and evidence"]
    E --> P["Gemini: interpret, investigate and propose a typed plan"]
    P --> A{"Policy and authority"}
    A -->|Permitted| J["Durable job and typed adapter"]
    A -->|Approval required| S["Staff decision / correction / takeover"]
    S --> J
    A -->|Forbidden| B["Refuse or escalate"]
    J --> R["Receipt: confirmed, failed or unknown"]
    R --> V["Verify outcome or follow up"]
    V -->|Still unresolved| E
    V -->|Verified| F["Resolve case and update guest"]
```

1. **Accept once.** Final guest turns and integration events carry stable identities and idempotency keys. Partial speech does not independently create tickets.
2. **Find the right scope.** A conversation can contain several problems. Reservation, unit and property context help correlate new information with existing work.
3. **Investigate.** Retrieval assembles relevant house facts, equipment information, historical conversations and verified resolutions. Evidence carries provenance and visibility rules.
4. **Plan centrally.** Gemini returns a structured plan: facts, missing evidence, actions, follow-ups and confidence. A deterministic rules path handles degraded provider conditions.
5. **Check authority.** The model proposes; policy, typed tool validation and staff permissions decide what can proceed. Changing a recommendation does not grant new permissions.
6. **Execute durably.** Jobs, retries, idempotency and receipts keep requests distinct from confirmed outcomes. A timeout is an unknown outcome, not success.
7. **Verify and learn from evidence.** A guest confirmation, valid repair evidence or an explicit staff verification can support resolution. Verified outcomes become evidence for later cases.

This is the common backbone for the voice interface, guest portal, staff copilot and integration events. It is implemented across [the API](apps/api/README.md), [the operations core](packages/tickets/README.md) and [the contract package](packages/contracts/README.md).

## Voice is an interface to the same operational system

Station supports two voice engines, plus human handover and interpretation:

| Path | Processing | Status |
|---|---|---|
| **Gemini Live** | Native realtime voice, with dedicated Gradium transcription when configured | Default |
| **Gradium pipeline** | Gradium streaming STT → Gemini Flash → Gradium streaming TTS | Feature-flagged with `VOICE_PIPELINE_MODE=gradium` |
| **Human interpretation** | Gradium native speech-to-speech between guest and teammate | Provider-backed, requires appropriate language/voice configuration |
| **Vonage Video / Audio Connector** | Handover rooms and an optional bidirectional PCM audio bridge | Implemented; Audio Connector is separately feature-flagged |

In a central-linked session, final guest speech goes to the conversations API. Confirmed central replies are spoken once; competing local replies are suppressed. Browser captions use the central conversation, and reconnect/retry logic retains the same turn identity. Microphone stop/start and replay behaviour have dedicated tests.

The guest interface supports English, German, French and Italian. Provider configuration and target-voice support still matter for each speech/translation route.

**Details:** [Voice README](apps/voice/README.md) · [Gradium](docs/integrations/GRADIUM.md) · [Gemini](docs/integrations/GEMINI.md) · [Vonage](docs/integrations/VONAGE.md)

## Guest and staff experience

| Surface | Entry point | Purpose |
|---|---|---|
| **Apartment station** | Physical device and NFC reader | In-apartment interaction and checkout prototype through the API boundary |
| **Guest app** | `/s/:reservationId#t=<guest-token>` | Stay information, voice/chat, issue reporting, requests, guide and guest-safe progress |
| **Operations sheet** | `/staff` | Queue, ownership and filters for cases needing attention |
| **Case workspace** | `/staff/cases/:caseId` | Ranked evidence, plan, approvals, conversation history, staff notes and case-bound copilot |

<img src="docs/media/guest-resolved.png" alt="Guest-facing resolved heating case showing the Fixed stage and guest-safe updates" width="320" />

*Captured from the Playwright pitch workflow after staff verification. Vendor and repair actions in this workflow use labelled simulation adapters.*

## Partner technologies in the working paths

| Partner | Where it is used | Documentation |
|---|---|---|
| **Google Gemini** | Central interpretation, planning, grounded answers and copilot; default realtime voice | [Models and integration](docs/integrations/GEMINI.md) |
| **Gradium** | Streaming recognition, optional streaming TTS pipeline and native human-to-human interpretation | [Speech integration](docs/integrations/GRADIUM.md) |
| **Vonage** | Verify v2 email OTP for staff 2FA, Video rooms and optional Audio Connector | [Authentication and handover](docs/integrations/VONAGE.md) |
| **Tavily** | Server-side local/public search and page extraction for concierge tools | [Voice code](apps/voice/README.md) |
| **Aikido** | Zen runtime instrumentation and security review tooling | [Security](SECURITY.md) |

Integrations being present is distinct from every optional path having been live-tested. In particular, no final Aikido vulnerability count or award eligibility is asserted here. The [challenge write-up](docs/CHALLENGE.md) maps source evidence to the supplied criteria and lists submission checks.

## Run locally

**Requirements:** Node 24 (CI target; Node ≥22.7 supported), Corepack and pnpm **10.30.3**. A disposable demo uses PGlite, so a local Postgres installation is unnecessary.

```bash
git clone https://github.com/iambodha/Arbio-Station.git
cd Arbio-Station
corepack enable
corepack pnpm install --frozen-lockfile
```

Create **separate** environment files. The root [`.env.example`](.env.example) is the inventory; app examples contain app-specific settings.

```bash
cp apps/api/.env.example apps/api/.env
cp apps/voice/.env.example apps/voice/.env.local
```

For the API:

- Set `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET` and `INTAKE_WEBHOOK_SECRET` to **three different random values of at least 32 bytes**. Generate each independently, for example with `openssl rand -base64 32`.
- For a disposable pitch demo, set `DEMO_MODE=true` and `DEMO_CREDENTIALS_FILE=.env.demo-credentials.json`. Leave `DATABASE_URL` and `PGLITE_DIR` unset so demo staff provisioning runs against the in-memory database.
- Set `ALLOWED_ORIGINS=http://localhost:5174` and an appropriate `BETTER_AUTH_URL` for your local API/auth setup.
- Set `GEMINI_API_KEY` or `GOOGLE_API_KEY` for the central model. Current central default: **`gemini-3.8-flash`**. With no provider available, the rules path is visibly degraded.

For voice:

- Set `PORT=3001`, `ARBIO_API_URL=http://127.0.0.1:8787` and `WEB_ORIGIN=http://localhost:5174`.
- Add `GOOGLE_API_KEY` for Gemini and `GRADIUM_API_KEY` for Gradium paths. Keep all provider keys server-side.
- Leave optional flags off until their credentials and configuration are ready. See the [voice README](apps/voice/README.md).

```bash
corepack pnpm check:env apps/api/.env --app api
corepack pnpm check:env apps/voice/.env.local --app voice
corepack pnpm dev
```

Default ports: **API 8787 · voice 3001 · guest/staff web 5174**. `VITE_DEV_PORT` can select another web dev port; coordinate API allowed origins and voice origin settings when changing ports. Optional public web settings go in `apps/web/.env.local`; never put secrets in `VITE_` variables.

For persistent development, configure `PGLITE_DIR`; for production, configure Postgres, migrations, HTTPS, persistent storage and production secrets. Disposable demo provisioning is not a production user-enrolment procedure. See [API setup](apps/api/README.md).

## Walk through a case

1. Start the disposable demo, then run `corepack pnpm demo:login lena` to obtain that local demo account's password and current TOTP code. Open `/staff` and sign in. Vonage email 2FA is an optional alternative when its flag and credentials are configured.
2. Use the guest-link tool for a seeded reservation. Open the generated `/s/<reservationId>#t=<token>` link in a separate guest tab. The token is captured into session storage and removed from the address bar.
3. Type or say: **“The heating in my apartment is broken and it is freezing.”** Voice sessions may ask for confirmation before opening a case; follow the prompt.
4. Open the case in the staff workspace. Review the evidence and plan, claim it, and approve an action for which your team has authority.
5. Observe the labelled simulation receipt. Verify the repair explicitly as staff; the guest can then see the resolved case and **Fixed** stage.

The backend deliberately distinguishes opening a work order from proving that a physical repair occurred. The demo's staff verification is an explicit assertion, not a claim that a real technician visited.

[Detailed walkthrough](docs/dev/golden-path.md) · [Guest/staff frontend](apps/web/README.md)

## Tests and verification

```bash
corepack pnpm check          # typecheck, lint, unit and integration tests
corepack pnpm verify         # script checks, production builds, typecheck, lint and tests
corepack pnpm e2e:local       # starts a disposable API for the legacy API scenario
corepack pnpm test:pitch      # Playwright: central guest → staff → verified repair → guest Fixed
corepack pnpm test:pitch:voice # Playwright: synthetic microphone input → one spoken reply
```

The pitch scripts require a running stack, locally generated demo credentials and Chrome. Their isolated defaults are web **15174** and API **18787**; override with `PITCH_WEB_URL` and `PITCH_API_URL` for your stack. The voice script also needs `PITCH_SPEECH_WAV` pointing to a PCM WAV with a spoken question and leading silence. Live provider tests require credentials and can incur provider charges.

**Validation snapshot, 29 November 2026:** `pnpm check` passed **1,623 tests**, with **one skipped**. Production builds passed. Playwright exercised staff password + TOTP, guest access, report creation, case claim, approval, simulated execution receipt, staff verification, guest-visible resolution, chat restoration and single voice playback with microphone restart. These are bounded test results, not a production SLA.

## What is implemented, simulated and prototype-stage

| Area | Current boundary |
|---|---|
| Central conversations, cases, evidence, policy, approvals, jobs and verification | Implemented and covered by automated tests |
| Central Gemini planner and default browser voice | Exercised with configured live providers during pitch verification |
| Hardware and NFC checkout | Team's API-connected physical prototype; server contracts in main, firmware outside this checkout |
| PMS, lock, vendor, payment and maintenance adapters | Labelled simulation in the demonstrated workflow; production providers require separate integration and authorisation |
| Gradium cascaded voice and Vonage Audio Connector | Implemented behind feature flags; separate configuration and verification required |
| Incident-management, learning-suggestion and audit HTTP surfaces | Some `/v1` operations remain explicit `501` stubs; see API documentation |
| Demo reset/advance | Legacy scenario controls; do not treat them as a reset of all central `/v1` state |
| Booking-reference + last-name guest sign-in | Preserved on [`simplified-workflow`](https://github.com/iambodha/Arbio-Station/tree/simplified-workflow), not advertised as a main feature |

## Repository guide

| Path | Read it for |
|---|---|
| [`apps/api`](apps/api/README.md) | Express API, authentication, central agent, evidence, cases, jobs and verification |
| [`apps/web`](apps/web/README.md) | React/Vite guest portal and staff operations UI |
| [`apps/voice`](apps/voice/README.md) | Voice transport, provider pipelines, interpretation and handover |
| [`packages/contracts`](packages/contracts/README.md) | Zod contracts, operation definitions, generated OpenAPI and shared tool catalogue |
| [`packages/tickets`](packages/tickets/README.md) | Domain rules, operational state machines and the legacy event-sourced ticket core |
| [`packages/api-client`](packages/api-client/README.md) | Typed clients for supported API surfaces |
| [`arbio_data`](arbio_data/README.md) | Provided mock/reference pack and its provenance |
| [`docs/hardware`](docs/hardware/README.md) | Device architecture, NFC interaction and integration boundary |
| [`docs/CHALLENGE.md`](docs/CHALLENGE.md) | Arbio layers, judging criteria, partner evidence and submission checklist |
| [`docs/api/openapi.yaml`](docs/api/openapi.yaml) | Generated HTTP reference; operation definitions are the source of truth |
| [`SECURITY.md`](SECURITY.md) | Security controls and reporting |
| [`docs/architecture`](docs/architecture) | Module responsibilities, authority boundaries and contracts |
| [`docs/orchestration`](docs/orchestration/README.md) | Build history and agent-work documentation; historical plans are not current feature claims |

**Branch policy:** `main` is the pitch/default branch. `simplified-workflow` preserves the smaller implementation. Older branch tips are preserved under dated archive tags, with a [branch archive manifest](docs/branch-archive.json).
