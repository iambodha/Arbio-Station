# ADR 0001: Four layers, one planner, voice is an interface

- Status: accepted (rebuild foundation, W0)
- Date: 2026-11-28
- Supersedes: nothing. `docs/decisions/0001-event-sourced-case-core.md` stays valid for the pure case core.
- Blueprint: A-001, A-006, V-001, V-009, R-005

## Context

Two operational systems run today: the API's case core (`packages/tickets`, rule planner) and
a second one inside voice (`apps/voice/.../v2t.ts`: regex triage, local TicketService, correlation,
KB loop, proactive scans). Voice persists locally first and forwards to the API afterwards,
swallowing errors (S2 V-001/V-002). Nobody can say which system is the truth.

## Decision

Station has four layers with one authority each:

| Layer | Owns | Lives in |
|---|---|---|
| Experience | voice, guest portal, operations table, 3-panel case workspace. Rendering, transport, session state. | `apps/voice`, `apps/web` |
| Intelligence | context engine (retrieval + provenance), history/memory, **the one planner**, evaluation | `apps/api/src/{agent,context,history}` |
| Operations | case / problem / incident state machine, policy & permissions, approvals, durable jobs, typed tool registry, adapters, verifiers | `apps/api/src/{cases,correlation,policy,tools,jobs,integrations,verification,intake}`, `packages/tickets` |
| Evidence | PostgreSQL operational state, conversations, history, sources with provenance, append-only hash-chained events | `apps/api/src/{db,store}` + W1 schema |

Rules:

1. **One API.** Every surface talks to `apps/api` over `/v1` (`docs/api/openapi.yaml`). No second
   HTTP authority (voice local ticket routes, MCP TicketService) may create or mutate operational state.
2. **One planner.** `apps/api/src/agent` is the only component that plans, for every trigger:
   voice/web turns, staff copilot, timers, detectors. Voice, web and MCP send raw turns and render results.
3. **Reasoning ≠ authority.** The planner returns a typed `Plan` (proposed tool calls). The policy
   engine decides `auto | needs_approval | forbidden`; only a durable job runs an adapter; only an
   adapter receipt or an explicit human assertion confirms an effect (ADR 0003).
4. **Voice is interface only.** It keeps audio, ASR/TTS, VAD, barge-in, translation, delivery receipts
   and ephemeral session state. It does not classify, correlate, own tickets, decide feasibility or
   learn. It may say "received" only after a `TurnAck`; outcomes only from stream events.
5. **Contracts are shared code.** `packages/contracts` (zod, browser-safe) is imported by API, web,
   voice and api-client. No surface defines its own case/ticket DTO.

## Consequences

- `apps/voice/packages/{triage,v2t-tickets}` and the voice regex intent path become migration
  sources for the central planner/evals, not runtime authorities (W4).
- The rule planner (`rules@1`) remains as fallback and guard (`AgentRun.degraded = true`).
- Anything that "decides" outside `apps/api` is a defect, caught by review and by the contract tests.
