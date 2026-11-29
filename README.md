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
- [What Station does](#what-station-does)
- [The three surfaces](#the-three-surfaces)
- [Architecture](#architecture)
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
| API | Hono, Drizzle ORM, PostgreSQL (PGlite in-memory for demo/dev), Better Auth (email + password + mandatory TOTP) |
| Web | React 19, react-router 8, Tailwind 4, Ark design tokens, Vite |
| Voice | Node WebSocket server, Gemini Live (native audio), Gradium STT and speech-to-speech, optional Vonage Video rooms |
| AI | Gemini through a provider-agnostic LLM gateway with a per-task model policy (OpenAI optional as fallback) |
| Quality | Vitest, Biome, GitHub Actions CI, a pre-commit gate, Aikido security scans on every merge |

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
| `GRADIUM_API_KEY`, `GRADIUM_API_URL` | voice | Streaming STT (`/api/speech/asr`) and speech-to-speech interpretation (`/api/speech/s2s`). |
| `VONAGE_APPLICATION_ID`, `VONAGE_PRIVATE_KEY_PATH` | voice | Optional Vonage Video room transport for guest ↔ human calls. |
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
- **Accountability.** Staff authenticate with a password plus mandatory TOTP. Every approval, command and tool call
  lands in an append-only, hash-chained audit log, with the human owner and the agent contributor recorded
  separately.
- **Security gate.** Every merge into `main` went through cross-vendor code review and an Aikido diff scan with no new
  finding scored ≥ 70 ([`docs/orchestration`](docs/orchestration/README.md)).

## Testing

```bash
corepack pnpm check     # typecheck + lint + all unit/integration tests across the monorepo
corepack pnpm verify    # scripts check + build + check
corepack pnpm e2e       # end-to-end scenario against the API
```

On `main` (29 Nov 2026), **1,469 tests in 193 files pass**:

| Package | Files | Tests |
|---|---:|---:|
| `apps/api` | 60 | 505 |
| `apps/voice` | 44 | 369 |
| `packages/tickets` | 40 | 307 |
| `apps/web` (guest + staff) | 44 | 249 |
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
| Vonage | Video room transport is implemented. A Vonage-based 2FA flow is not built yet: see [docs/integrations/VONAGE.md](docs/integrations/VONAGE.md). |

## Further reading

- [docs/CHALLENGE.md](docs/CHALLENGE.md): how Station answers the three layers, plus technical complexity, UX,
  creativity and "would we use it on Monday".
- [docs/integrations/GRADIUM.md](docs/integrations/GRADIUM.md) · [GEMINI.md](docs/integrations/GEMINI.md) ·
  [VONAGE.md](docs/integrations/VONAGE.md)
- [docs/dev/golden-path.md](docs/dev/golden-path.md): run and exercise the full chain
- [docs/architecture/ownership.md](docs/architecture/ownership.md): module ownership and public interfaces
- [docs/orchestration/](docs/orchestration/README.md): how the multi-agent build was planned, reviewed and gated
