# Brief S1 — Survey: backend core (api, tickets, api-client) — READ-ONLY

Worktree: `D:\Arbio-Station\.wt\survey-core` (detached at origin/integration c3401bf). Do not commit.

## Goal
Build an accurate map of what the backend core has built, and what is broken, so the manager can
re-architect it into the four layers. This is a survey: read code, run read-only git commands, you MAY
run `pnpm install` and targeted tests for evidence, but do not edit source.

## Investigate
1. `apps/api` (Hono API): routes, auth (staff + guest JWT), HMAC intake, SSE, DB (Drizzle/Postgres/PGlite),
   schema tables, event/audit store, integrations folder, demo mode. List every route with method+path.
2. `packages/tickets`: the event-sourced domain — entities, events, state machine, planner(s) (rule vs LLM),
   policies/approvals, proactive detectors, dedupe/correlation logic, data loader (`src/data/load.ts`).
   Identify exactly where "ActionExecuted" happens without an external receipt, where dedupe merges distinct
   problems, and where intelligence/planning lives.
3. `packages/api-client`: the shared contract — what types/endpoints it exposes, who consumes it.
4. Unmerged branch work: `git log origin/integration..origin/ticket-system` (commit a42e680, 18 files) —
   classify each changed file: already in integration in another form / needed / obsolete / conflicting.
   Use `git diff origin/integration...origin/ticket-system`.
5. Historical dataset: where the synthetic Arbio data lives (reservations, conversations, contacts,
   repairs, properties, knowledge, locks, 14 scenarios) and how it is loaded.

## Report → `D:\Arbio-Station\orchestration\reports\S1-core.md`
Sections: Inventory (with paths) · Domain model as-is · Where intelligence lives today · Known defects
(with file:line) mapped to blueprint IDs (A-008, A-014, A-015, D-*, SEC-*) · ticket-system a42e680
classification table · What to KEEP / REWORK / DELETE for the new layered architecture · Proposed
module boundaries for: context engine, history engine, planner, policy engine, tool registry, job runner.
