# Arbio Station Rebuild — Architecture & Execution Plan (DRAFT v0, pending survey reports)

## Branch strategy — UPDATED 2026-11-28 23:15 (user): **`main` is the one canonical branch.**
`main` fast-forwarded to `rebuild` (700049f) then 3784c57 (cherry-picked teammate voice commit 6aa6d65 from `integration`).
All workstream branches `rb/<name>` merge into `main` after review + Aikido gate; teammates push/PR to `main`.
`rebuild` is retired (left in place until branch cleanup). Original notes below are historical.

### (historical)
- `main` is a strict ancestor of `origin/integration` (119 behind, 0 ahead) → it can be fast-forwarded.
- Work happens on **`rebuild`** (cut from `origin/integration` c3401bf, preserving its infrastructure).
  Agents work on `rebuild/<workstream>` branches in their own worktrees; the manager merges each into
  `rebuild`, runs the full verification, pushes, and fast-forwards `main` at every green milestone.
- Old branches are never deleted; they get documented in `docs/branches.md` (R-004).

## Target layout (four layers)
```
packages/
  contracts/        ← NEW. Canonical entities + zod schemas + event types + case state machine (R-005, A-008, A-012)
  evidence/         ← NEW. Postgres schema (Drizzle), importer, provenance, retrieval queries (D-001..D-013)
  intelligence/     ← NEW. context assembler, history/memory engine, central planner (LLM + rule fallback), copilot (A-001..A-005, A-022, A-024)
  operations/       ← evolves packages/tickets: case/problem/incident state machine, policy engine, approvals,
                      tool registry, durable job runner/outbox, follow-up scheduler, verifiers (A-006..A-021)
  adapters/         ← NEW. PMS, locks, maintenance, cleaning, comms, payments — each simulation|sandbox|live (I-*, R-006)
  api-client/       ← keeps role: the typed HTTP/SSE contract every surface uses (built on contracts)
apps/
  api/              ← Hono: thin HTTP/SSE/auth shell over operations+intelligence; worker process entry (O-008)
  voice/            ← interface ONLY: audio transport, ASR/TTS, barge-in, session; sends turns to /conversations/:id/turns,
                      streams status back. No ticket store, no planner, no regex triage as truth (V-001..V-011)
  web/              ← guest portal (server-side projections only) + staff ops table + 3-panel case workspace (S-*, G-*)
evals/              ← 14 scenarios as fixtures, harness, golden E2E (E-001..E-010)
```

## Core flow (one authority)
guest turn (voice/web) → `POST /conversations/:id/turns` (idempotent `turn_id`) → persist message →
case correlation (problem fingerprint; `problem_id` ≠ `case_id` ≠ `incident_id`) → context assembler
(relational + FTS, permission-filtered, with provenance) → planner (typed JSON plan) → policy engine
(auto / approval / forbidden) → durable job → adapter → receipt → `ExecutionConfirmed` → follow-up timer →
verifier → `resolved`. Every step is an event on the case timeline; staff copilot uses the SAME context+tools.

## Integration discipline (user requirements, 2026-11-28)
- **One API.** A single Hono server (`apps/api`) is the only HTTP surface: guest, staff, voice, copilot,
  webhooks, admin/demo. One `pnpm dev` starts API + worker + web + voice; one port for the API.
- **Contract first.** W0 writes `docs/api/openapi.yaml` + `packages/contracts` (zod) BEFORE parallel work.
  Resource-oriented REST, plural nouns, `/v1` prefix, cursor pagination, RFC 9457 problem+json errors,
  `Idempotency-Key` header on every mutating call, ISO-8601 UTC, snake_case JSON or camelCase (decided in W0,
  applied everywhere), SSE for event streams. `packages/api-client` is generated/typed from the contract.
  Contract tests (E-010) fail CI when any surface drifts.
- **Company stack (S6, `reports/S6-arbio-stack.md`).** Arbio states: TypeScript, React + Express backend,
  PostgreSQL + MongoDB, AWS (Frankfurt eu-central-1); shipped schemas use REST, camelCase, Zod, `{data, meta}`
  envelopes, cursor pagination, idempotency keys, `{eventId, resource, action}` events; LLMs Gemini + OpenAI
  (fallback); voice ElevenLabs/Twilio/Aircall; PMS multi (Hostaway first, Mews/Guesty/apaleo/Smoobu/vOffice);
  Nuki, Chekin, Stripe. Our alignment:
  - Contract: Zod (already) + `{data, meta:{nextCursor,…}}` envelope + `{eventId, resource, action}` event naming.
    → W0 follow-up pass to switch envelope from `{data, nextCursor}` if W0 used that.
  - DB: Postgres (+pgvector later) behind repository interfaces; deploy target AWS eu-central-1 (Dockerfile/ECS notes).
  - LLM gateway: provider abstraction, Gemini default + OpenAI fallback (A-005).
  - Adapters: Hostaway-first PMS adapter behind multi-PMS interface; Nuki locks; Twilio/ElevenLabs voice
    channel adapter beside the existing Gemini Live transport; Stripe payments (simulation mode).
  - DECIDED (user, 2026-11-28): **port the API shell from Hono to Express 5.** Sequenced right after W0 lands
    (W-express, brief ready) so route skeletons are ported once. P1 layer workers write framework-agnostic
    services + zod-validated handlers; route files are thin `(deps) => Router` factories.
  - Pitch caution: say "matched your publicly stated stack/integrations"; don't quote bundle internals.
- **Every workstream = builder agent + reviewer agent** (different vendor, e.g. Devin builds → Codex
  `codex exec review` reviews). Merge gate: typecheck + lint + unit + contract tests green, review findings
  addressed, Aikido scan clean of new criticals.
- **Integration agent** owns the `rebuild` branch merge queue + golden E2E; the manager only directs.
- **Branch cleanup** (archive placeholders/lanes) only after `main` is the rebuilt, green product.

## Phases & parallel workstreams (draft)
- **P0 Foundation (blocking, short):** W0 contracts package + case state machine + event model.
  In parallel: W-tooling (root verify command, env validation, CI), W-fix (make current build/tests green).
- **P1 Layers (parallel, disjoint folders):** W1 evidence (schema+import+retrieval) · W2 intelligence
  (context+planner+copilot) · W3 operations (policy, tools, jobs, verifiers, adapters in simulation) ·
  W4 voice thin-client · W5 staff workspace UI = **HUMAN teammate** (handoff kit H1; agents only serve the
  `/v1/cases`, workspace, evidence, approvals, copilot APIs it needs) · W6 guest portal hardening · W7 evals harness.
- **P2 Integration:** wire API routes, golden E2E (lock-battery scenario from blueprint), demo server for user.
- **P3 Loop:** Aikido scan → fix → re-verify; polish UI; expand adapters.
