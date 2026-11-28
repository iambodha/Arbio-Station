# ADR 0004: Durable jobs on PostgreSQL (outbox + leased workers)

- Status: accepted (W0); implementation W3
- Date: 2026-11-28
- Blueprint: A-009, A-010, A-011, A-013, A-017, O-008, E-011
- Contracts: `Followup`, `NextEvent`, `ToolExecution`, `JobId` (`job_`)

## Context

The write lock, job plan, replay cache, rate limits, SSE bus, detector position and dedupe maps live
in process memory. Jobs created by `create_job` are lost on restart; `setInterval(tick)` drives timers;
detectors run only in demo mode (S1 defects #12, #13, #16).

## Decision

- A Postgres-backed durable queue, not a new vendor (Temporal stays an option if measured needs demand it).
  Tables owned by `apps/api/src/jobs`: `jobs` (kind, payload, status, attempts, `next_run_at`,
  `lease_until`, `idempotency_key` unique per tenant, `last_error`) and a transactional **outbox**
  written in the same transaction as the domain events that require work.
- Workers claim with `SELECT … FOR UPDATE SKIP LOCKED` and a lease; an expired lease is re-claimed.
  A separate worker process (O-008) runs them; the API only enqueues.
- Job kinds: `execute_action` (one `ToolExecution` attempt), `reconcile_action`, `followup_due`,
  `sla_check`, `detector_sweep`, `deliver_guest_message`, `planner_run`.
- Every unresolved case has a `nextEvent` with a deadline backed by a scheduled job (A-017); the old
  `tick()` timers become scheduled jobs; detectors become scheduled producers into intake/correlation.
- Retries follow the tool's `retryClass`; `non_idempotent` tools never retry blindly; an unknown outcome
  schedules `reconcile_action` first (A-011). Idempotency keys are stable across attempts (A-010).
- Case writes use DB optimistic concurrency (`Case.version`, `If-Match` on commands) instead of the
  in-process `#serial` lock (A-013).

## Consequences

- "Kill the worker mid-job" (A-009) resumes or ends in an explicit failure state.
- Rate limits, HMAC replay cache and SSE fan-out move to shared stores before running two API instances.
