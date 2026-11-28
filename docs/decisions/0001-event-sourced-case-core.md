# ADR 0001: Event-sourced case core (decider pattern)

- Status: accepted (hackathon), revisit before production
- Date: 2026-11-28
- Owner: case service (ticket core)

## Context

Arbio's guest problems become **cases** that change many times a day: new guest messages,
technician notes, owner emails, a cleaner running late, a lock battery dying. Today one person
reads everything, opens cases, hands work to teams and chases it. We need a core that:

- knows who still has to do what, and why it waits;
- reacts to time (SLA, 30-minute guest updates, 15/60-minute escalations);
- enforces trust rules: bots propose, people approve within their authority, owners consent in writing;
- can explain every decision afterwards (audit, staff timeline, "why can't this close?");
- can be replayed against the 14 situations in the data pack, deterministically.

Arbio's stack is TypeScript, Node, PostgreSQL, Zod, Vitest, Biome. Their principle:
"specs, decision records and tests keep coding agents on the rails".

## Decision

A pure, framework-free package `packages/tickets` using the **decider pattern**:

- `decide(command, state, ctx) → events | DomainError`
- `evolve(state, event) → state`, `replay(events) → state`
- `tick(now, state, data) → events` for time-based rules

One event stream per case. Events are the audit log and the timeline. Policy decisions,
including denials, are events (`PolicyEvaluated`), so "the bot tried to grant 40% and was
stopped" is a fact in the log, not a missing line.

All I/O sits behind ports with in-memory implementations backed by the data pack:
`ArbioDataSource` (read-only), `JobPlan` (cleaning and repair plan), `EventStore`.
Clock and IdGenerator are injected. Rules (SLA, team hours, limits, budgets, shared building
systems, action tiers) are **config**, not code.

## Consequences

Good:
- Deterministic tests and scenario replays; the same events always rebuild the same case.
- Every rule from HOW_WE_WORK has one home (config or a small pure function) and a test.
- The Postgres adapter is simple: `events(case_id, seq, type, payload jsonb, …)` with
  `unique(case_id, seq)` for optimistic concurrency; projections for staff lists later.
- Other teams integrate against Zod contracts (`GuestCaseInputSchema`, `CommandSchema`,
  `CaseEventSchema`) instead of internals.

Costs / risks:
- Event schemas need versioning once persisted (add `schemaVersion` + upcasters before production).
- Cross-case operations (merging into a building incident) are two appends orchestrated by the
  service, not one transaction. Acceptable for now; use an outbox or a process manager later.
- Reading a case means replaying it; fine at Arbio's volume, add snapshots if streams get long.

## Alternatives considered

- **CRUD tables with status columns**: simpler to start, but loses the "why", makes SLA timers
  and audit an afterthought, and cannot replay situations.
- **Workflow engine (Temporal etc.)**: strong for timers, but heavy for a 28-hour build and
  hides domain rules in workflow code.
