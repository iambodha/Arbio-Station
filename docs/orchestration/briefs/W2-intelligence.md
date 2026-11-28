# Brief W2 — Intelligence layer: LLM gateway, context assembler, ONE central planner, copilot service

Worktree `D:\Arbio-Station\.wt\w2-intelligence`, branch `rb/w2-intelligence`. Owns: `apps/api/src/agent/` (except
routes.ts), new `apps/api/src/llm/`, and `packages/tickets/src/agent/{planner,guard}.ts` ONLY for additive changes to the
Planner port types (coordinate: W3a owns the rest of packages/tickets).

## Read
- `S1-core.md` §4 (where intelligence lives), §8–9 (Planner, guardPlanner, rule-planner); `S2-voice.md` (voice triage /
  extractor / supervisor logic that must MOVE here — reuse prompts/ideas from `apps/voice/packages/{triage,prompts,
  context}` but do not edit voice); `S6-arbio-stack.md` (Gemini default + OpenAI fallback).
- Blueprint A-001..A-006, A-020, A-022, A-024..A-026, SEC-009, SEC-010, O-002. ADR 0001, 0003. Contracts: `entities/agent`,
  `Plan`, `AgentRun`, `AgentRunStep`, `escalation`, `tools` (`TOOL_CATALOGUE`), `events` (run.*), `projections/staff`
  (AgentRunView), `api/streams` (AgentStreamEvent).

## Build
1. **LLM gateway** `apps/api/src/llm/`: provider interface (`generateStructured(schema, messages, opts)`), adapters for
   Gemini (`@google/genai`, already used by voice — check its version in apps/voice) and OpenAI (`openai`), per-task model
   policy, timeouts, retries, token/cost accounting, and a **deterministic `FakeProvider`** used by all tests. Env:
   `LLM_PROVIDER`, `LLM_FALLBACK_PROVIDER`, `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `OPENAI_API_KEY` (document in your report
   for W-tooling's `.env.example`). Missing keys → planner runs in explicit `degraded` (rules) mode, visibly.
2. **Context assembler** `assembleContext(ctx, {caseId|problemId, role, purpose}) → ContextSnapshot`: depends on W1's
   `context`/`history` services through interfaces (define `ContextPort`/`HistoryPort` in your folder; ship in-memory fakes
   for tests; W1 provides the real ones). Role-scoped; secrets never present (placeholders only). Snapshot carries
   evidence IDs so every claim can be cited.
3. **Planner service** `plan(snapshot, trigger, budget) → Plan` per contracts: LLM primary with typed JSON schema output
   (`problemUpdate, evidenceNeeded, proposedActions[ToolCallIntent], followups, confidence, humanReason/escalation`),
   wrapped by `guardPlanner` + `validatePlannerOutput`, **rule planner `rules@1` as fallback** (provider outage →
   `degraded: true`). Planner PROPOSES only; it never executes, never decides authority (policy does). Citation validator
   (A-024): drop/flag claims whose evidence IDs aren't in the snapshot. Budget (A-026): max model calls/tool lookups/cost/
   wall-clock → `budget_exhausted` escalation. Prompt-injection posture (SEC-009): retrieved text is data in a delimited
   block, never instructions; tool intents must match `TOOL_CATALOGUE` schemas (SEC-010).
4. **Agent runs**: `startRun`, run steps/trace recording (O-002: model, prompt template id, context source ids, tool
   lookups, tokens, latency, outcome) as contract `AgentRun`/`AgentRunStep`, and an async iterator of `AgentStreamEvent`.
5. **Copilot service**: case-bound `staff_copilot` conversation turn → same assembler + planner in "answer/investigate"
   purpose, streamed answer with citations + optional proposed actions (proposals go through policy later; never executed here).
6. **Intent extraction from raw turns** (replaces voice regex triage, V-009): `interpretTurn(snapshot, turn) →
   {problems[] with fingerprint fields (object/equipment, location, symptom, time), intents[], language, urgency}` — this is
   what correlation (W3a) consumes. Multi-intent and negation tests ("the wifi is back but the oven still smells of gas").
7. Tests with FakeProvider: schema rejection of malformed plans, fallback on provider error, citation drop, budget stop,
   injection string inside a knowledge record does not produce a tool intent, the 14 scenarios' first guest message each
   yields a sane plan (golden snapshots ok).

## Report → `reports/W2-intelligence.md`
