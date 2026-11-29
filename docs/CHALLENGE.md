# How Arbio Station solves the challenge

The brief offered three layers and said *pick one, two, or all three*. Station does **all three on one shared case
model**. That is the core design choice. Layer 1, 2 and 3 are not three products glued together: they are three views
of the same case, written by the same central agent, governed by the same policy engine.

```text
            LAYER 1                      LAYER 2                         LAYER 3
   Guest voice / chat agent     Human handover + live copilot     Self-managing case system
            │                              │                               │
            └──────────────┬───────────────┴───────────────┬───────────────┘
                           ▼                               ▼
                One Conversations API  ──────▶  One case (problem · case · incident)
                One context assembler            One state machine · one owner · one next actor
                One planner (Gemini)             One policy engine · one audit chain
```

Contents:

1. [Layer one: solve the guest problem without a person](#layer-one-solve-the-guest-problem-without-a-person)
2. [Layer two: help the person who has to take over](#layer-two-help-the-person-who-has-to-take-over)
3. [Layer three: manage everything behind the problem](#layer-three-manage-everything-behind-the-problem)
4. [User experience](#user-experience)
5. [Technical complexity](#technical-complexity)
6. [Creativity](#creativity)
7. [How well it actually works: would we use it on Monday?](#how-well-it-actually-works-would-we-use-it-on-monday)

---

## Layer one: solve the guest problem without a person

> *Think voice or chat that actually handles the case end to end instead of just answering questions.*

**What the guest gets.** A guest app at `/s/:reservationId` and a voice concierge ("Station") that speaks EN/DE/FR/IT.
The guest says *"the heating is not working and it's freezing"*. Station does not answer with an FAQ: it opens a case,
investigates, acts, and keeps the guest updated until the heating is verifiably fixed.

**How "end to end" is achieved, step by step:**

| Step | What happens | Where |
|---|---|---|
| Hear | Gemini Live handles the realtime conversation. Gradium STT runs alongside as a safety net: if the guest finished a sentence and Gemini's voice detection missed it for 2.2 s, the transcript is fed back so the guest never sits in silence. | `apps/voice/packages/{providers,core}` |
| Record honestly | The final turn goes to `POST /v1/conversations/:id/turns` with `Idempotency-Key: <turnId>:1`. Station says "I've passed this to the team" **only after central returns 202**. On failure it says "pending" and retries the same turn. | `apps/voice/apps/server/src/central`, `apps/api/src/conversations` |
| Understand | Gemini (`interpret_turn`, fast tier) turns the utterance into a structured problem update: object, symptom, location, urgency, language. | `apps/api/src/agent/interpretation.ts` |
| Deduplicate | Correlation decides whether this is a new problem, more detail on an existing one, or related to a building incident. A repeated call enriches the same case instead of creating a duplicate. | `apps/api/src/correlation` |
| Investigate | The context assembler pulls the reservation, unit, equipment, verified past resolutions, vendor reliability and current policy, visibility-filtered and with provenance. | `apps/api/src/{agent,context,history}` |
| Decide | Gemini (`plan`, reasoning tier) proposes typed actions. The policy engine classifies each as auto, approval or forbidden. The rules planner is the guardrail and fallback. | `apps/api/src/{agent,policy}` |
| Act | Allowed actions run as durable jobs (idempotent, with timeouts and retries) through the tool registry, and produce receipts. | `apps/api/src/{jobs,tools,integrations}` |
| Follow up | Every unresolved case has a next expected event and a deadline. A timer fires if the technician doesn't answer, and the alternate route or escalation runs. | `apps/api/src/jobs`, `packages/tickets` |
| Close | `resolved` needs a verifiable condition (telemetry back above threshold, guest confirmation, vendor completion) or a human override. "Message sent" can never resolve a heating case. | `apps/api/src/verification` |
| Inform | The guest sees a guest-safe status projection and hears confirmed updates over the conversation event stream. Internal notes, vendor details and access codes are filtered out server-side. | `GET /v1/conversations/:id/events`, `packages/tickets/src/guest-view` |

**Proactive, not just reactive.** Detectors create or update cases *before* the guest complains: smart-lock battery
low, cleaning overlapping check-in, double booking, cleaner day off, unit out of order (`packages/tickets/src/detectors`).
When the guest then calls about the lock, the call enriches the existing case.

**Beyond complaints.** The concierge also handles stay requests and location-aware recommendations, rendered as
companion cards on the guest's screen (weather, places, transit, practical info). Local search is backed by Tavily.

## Layer two: help the person who has to take over

> *A widget that listens to the conversation while it is still going, suggests what to say, looks things up, and
> gives the person tips in the moment.*

Station supports the human in two places: **on the live call**, and **in the case workspace**.

### On the live call: the handover console (`apps/voice`)

A voice session has three roles (`guest`, `human`, `operator`) and three modes:

| Mode | What it is for |
|---|---|
| `ai` | Station handles the guest alone (layer one). |
| `direct` | A person from the guest-communication team talks to the guest. |
| `translated` | The person and the guest speak **different languages**. Gradium speech-to-speech interprets both directions in real time. |

While the person is on the call:

- **It listens live.** Gradium STT transcribes both sides as they speak. The human sees a running transcript with the
  original language, and the translation when interpreting.
- **It suggests what to say.** A Gemini supervisor (`gemini-3.5-flash` by default) reads the live conversation plus
  approved, unit-scoped house sources. It returns validated **guidance** typed as `answer`, `clarify`, `conflict` or
  `wait`, with source IDs and stated uncertainties. Hidden reasoning is never shown.
- **It looks things up.** Guidance cites house documents and history (`SourceReference`: page, version, excerpt, and
  whether it may be spoken or displayed). Relevant cards can be pushed to the guest's screen with one click.
- **It gives tips in the moment.** A `conflict` flags when what the guest says contradicts the record (for example,
  booking dates or access times). `wait` tells the person to let the guest finish. Guidance is versioned against
  the transcript, and stale suggestions are discarded automatically.
- **It handles the handover honestly.** Switching mode bumps a mode epoch, so audio and suggestions from the
  previous mode can never leak into the new one. Gaps in coverage (a provider drop, say) are recorded and shown.

### In the case workspace: the staff copilot (`/staff/cases/:id`)

When a case needs a person, the investigation is **already done**:

```text
┌─ EVIDENCE (ranked) ─┬─ CASE ─────────────────────────────┬─ COPILOT ───────────────┐
│ E1 Telemetry 0.97   │ Brief with citations [E1][E2]      │ "Why not a backup code?"│
│ E2 Past case 0.91   │ Plan ✓ ✓ ✓ ● ○                     │  ✓ read guest messages  │
│ "Why: same lock,    │ ┌ Approval card ────────────────┐  │  ✓ checked policy       │
│  3 weeks ago"       │ │ Dispatch Kowalski · €85 · 45m │  │ Answer with [E3][E6]    │
│ → open source       │ │ Approve  Edit  Reject  Take over│ │ [Draft guest reply]     │
│                     │ └───────────────────────────────┘  │ [Compare options]       │
│                     │ Activity timeline (voice + text)   │ Correct Station         │
└─────────────────────┴────────────────────────────────────┴─────────────────────────┘
```

- The copilot is the **same central agent** as the voice line (`copilot_answer`, reasoning tier), with the same
  context and tools, limited by staff permissions.
- It streams its tool steps ("searching history…", "checking policy…") so the person can see what it is doing.
- Every claim cites evidence. Clicking `[E2]` jumps to and highlights the source card, and every card opens its
  original record with provenance.
- One-click commands: investigate, compare options, draft a guest reply, retry vendor, schedule follow-up, escalate.
- **Correct Station** records what was wrong, what should have happened and why. Corrections improve future
  recommendations but **never expand authority**.

## Layer three: manage everything behind the problem

> *A ticketing system that knows which team still has something to do, changes its own tickets when something new
> happens, and makes ownership obvious at every step.*

### Knows which team still has something to do

The case core (`packages/tickets`) is **event-sourced**: incidents → cases → subtickets, each owned by a real Arbio
team (`guest_comm_de_at`, `property_management_de`, `property_management_at`, `guest_experience`, `central_ops`,
`finops`). Every ticket computes a **next actor**:

```ts
NextActor = { kind: 'person' | 'team' | 'guest' | 'external_party', id, team, reason, dueAt, ticketId }
```

So the system always answers "who has to move next, why, by when, and on which ticket in the tree". A parent case
that is blocked by a child subticket shows the child's owner as the next actor. Guest Communication stays responsible
for the guest throughout, as Arbio's `HOW_WE_WORK` requires.

### Changes its own tickets when something new happens

- New guest turns, device signals and vendor replies go through **correlation**. They update the existing problem,
  link an incident, or open a new problem, and the explanation is recorded. Links can be undone.
- The **planner** re-runs on new facts. Priority changes carry plain-text reasons (`PriorityChanged`).
- **Timers** fire when an expected event doesn't arrive (vendor silence, an unconfirmed fix) and move the case to the
  alternate route or escalate it. No case can sit "in progress" without a next event.
- **Detectors** (lock battery, cleaning conflict, double booking, cleaner day off, out of order) open or enrich cases
  on their own.
- The case state machine (`new → investigating → executing → waiting → needs_human → verifying → resolved / failed /
  cancelled`) rejects invalid transitions. Commands use optimistic concurrency (`If-Match`), so two writers can't
  authorize conflicting plans.

### Makes ownership obvious at every step

- The **Operations Sheet** (`/staff`) shows the whole portfolio as a spreadsheet: case, property, guest, priority,
  AI state, next action, *waiting on*, SLA countdown, owner, confidence, channel and last update. Preset views
  (`Needs me`, `AI managing`, `Waiting`, `SLA risk`) have live counts. The filter state lives in the URL, so a view can
  be shared.
- Claim, release, hand over (with a reason), escalate and take over are explicit, audited commands.
- **Human accountability with agent delegation:** the timeline records the human owner and the agent contributor
  separately, following Linear's delegation pattern. Take over pauses the agent on that case, and Hand back resumes it.
- Every approval, command and tool call is in an append-only, hash-chained audit log (`/v1/audit/*`).

## User experience

The brief says the look and feel counts as much as the function. These were deliberate choices:

- **One design language.** Both apps use Arbio's own Ark tokens (Neue Haas Grotesk and Monument Grotesk Mono, the
  lime brand accent, the dark-100 inverse), so Station feels like Arbio, not a hackathon bolt-on. Light and dark
  themes both work.
- **Supervision, not data entry.** The staff landing page is a dense, calm, full-width sheet, not a queue of cards.
  The guiding question was "what is the minimum a person must look at to decide?". The answer is the approval card:
  action, cost, ETA, risk if skipped, evidence chips and alternatives, with the decision buttons one click from the
  evidence.
- **Keyboard first.** `j`/`k` moves, `Enter` opens, `Esc` returns to the *same row with the same filters*, and `/`
  searches. Every control has a visible focus ring.
- **Honest states, everywhere.** Buttons show *Sending… waiting for Station* until the server confirms; nothing flips
  to "done" optimistically. Failures render inline as alerts. Simulated adapters carry a `SIMULATED` badge. A
  "Live / Reconnecting / Stale" indicator tells staff whether they are looking at fresh data.
- **Explainability as UI.** Every AI claim is a citation you can click, and every evidence card says *why* it is
  relevant. The copilot shows its tool steps. The answer to "why should I trust this?" is always one click away.
- **Responsive.** Below 1100 px the three panels become tabs, and citations switch to the evidence tab automatically,
  so approvals and chat work on a tablet in the field.
- **Guest side.** The guest app is mobile first, with a clear issue stage, notifications and a voice orb. The guest
  never sees internal reasoning, only confirmed status in plain language and their own language.
- **Accessible by default.** Real table semantics with `aria-sort`, labelled controls, native dialogs,
  `prefers-reduced-motion` respected, and live regions for streaming copilot text.

The approved design reference is in `docs/superpowers/mockups/staff-workspace.html`. The guest UI design is in
`docs/superpowers/specs/2026-11-28-guest-ui-design.md`.

## Technical complexity

What made this hard, and how it was solved:

| Challenge | Solution |
|---|---|
| Three surfaces that historically each owned their own "ticket" | One contract (`packages/contracts`, Zod → OpenAPI), one case service as the **only writer** of case state, and the voice app's local ticket store deleted |
| LLM output driving real-world actions | Typed plans validated against a JSON schema. The LLM *proposes*, a policy engine *authorizes*, and free text never becomes a command. Guest text, history and tool output go only into the plan, which must pass policy before any tool runs. |
| Realtime voice that must never lie | Honest ACK (persist, then speak), idempotent turn ids with replay safety, a Gradium STT dead-air rescue next to Gemini Live VAD, barge-in handling, and mode epochs so audio from one mode never leaks into the next |
| Two languages on one call | Two independent, concurrent Gradium speech-to-speech streams (guest → human, human → guest), with generated audio never fed back into STT |
| Actions in the physical world are slow and uncertain | Durable job queue with leases, retries, timeouts and a separate worker. `requested ≠ confirmed`; timeouts are `unknown` and are queried before any retry. |
| Duplicate vs distinct problems | Problem-instance correlation (object, location, symptom, time) instead of category/title matching. `problem_id`, `case_id` and `incident_id` are kept distinct, and links can be undone with an explanation. |
| Grounded answers | A hybrid context assembler (relational joins + text relevance + verified outcomes + recency), visibility filtering before the model sees anything, and a citation surface in the UI |
| Simulation vs reality | Runtime modes (`simulation · sandbox · live`), a per-adapter mode and health, no silent fallback, and the adapter mode on every receipt |
| Concurrency | Optimistic concurrency on case commands, per-key idempotency on every mutation, and stale-response guards in the UI |
| Building it fast without chaos | A multi-agent build with one owner per folder, contract-first interfaces, cross-vendor code review and an Aikido security gate on every merge. The full trail is in `docs/orchestration/`. |

Scale of the result on `main`: about 1,050 tracked files and **1,469 passing tests** across six packages (see the
[README](../README.md#testing)).

## Creativity

- **"The ticket system stops being the product."** It becomes the durable memory of unfinished work. The product is
  the outcome: a fixed problem, verified.
- **One brain, many mouths.** The voice concierge, the guest app, the background worker and the staff copilot are the
  *same* agent with the same context and the same tools, limited by different permissions. Ask the copilot "why?" and
  you get the reasoning the voice line acted on.
- **Interpretation as a first-class mode.** A German-speaking teammate can resolve an Italian guest's problem on a
  live call, with Gradium interpreting both ways while the Gemini supervisor coaches in English.
- **Proactive cases.** A dying lock battery opens a case before the guest is locked out. The guest's later call
  joins that case instead of starting over.
- **Learning that cannot escalate itself.** Staff corrections are stored as structured feedback and retrieved for
  similar cases, but they can never grant the agent new authority. Repeated manual refunds do not become autonomous
  refunds.
- **Honesty as a feature.** Simulated outcomes are badged, unknown outcomes stay unknown, and the guest is told
  "pending" rather than a comforting lie.

## How well it actually works: would we use it on Monday?

**What works today, end to end, on `main`:**

- A guest turn by voice or chat → central conversation → correlated case → Gemini plan → policy-gated approval →
  staff workspace → approval → durable job → receipt → guest update. This is exercised by the golden-path
  integration test and documented step by step in `docs/dev/golden-path.md`.
- The staff sheet and workspace are wired to the real `/v1` API with live server-sent events, and a mock mode
  supports UI work.
- Staff sign-in with password plus mandatory TOTP, the guest-link flow, and the audit chain.
- 1,469 tests green, plus CI, a pre-commit gate and a security gate.

**What stands between this and Monday morning in production:**

| Gap | Why it matters | What is needed |
|---|---|---|
| External adapters are **simulated** (PMS, smart locks, vendor dispatch, payments) | Station can decide and authorize, but real side effects need real providers | Provider credentials, webhook registration and Arbio's authorization. The adapter registry and receipt contract are ready, so each adapter is a contained piece of work. |
| Synthetic data | Retrieval quality on real history is unmeasured | Import real reservations, conversations and repairs through the existing importer, then run the retrieval benchmark |
| Model quality not yet gated by evals | Recommendation quality needs a release gate | Turn the 14 scenarios into the eval harness already planned (source faithfulness, policy compliance, recommendation rubric) |
| Ops hardening | A pilot needs hosted Postgres, separate API and worker processes, alerting and backups | Dockerfile and worker split exist. Hosting, alerting and runbooks remain. |

**Our honest answer:** on Monday the guest-communication team could use Station as a **supervised co-pilot in
simulation/sandbox mode**. Every case would arrive pre-investigated, with evidence, a recommendation and a one-click
decision, and the team would perform the real-world step themselves. That already removes most of the
context-gathering work. Autonomous execution would switch on per adapter as real integrations are authorized, and
the runtime-mode labels make it obvious at every moment which parts are real.
