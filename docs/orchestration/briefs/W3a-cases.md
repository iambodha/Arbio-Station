# Brief W3a — Operations core: case/problem model, correlation, state machine, verification, policy

Worktree `D:\Arbio-Station\.wt\w3a-cases`, branch `rb/w3a-cases`. Owns: `packages/tickets/**` (except W2's additive
Planner-port types), `apps/api/src/{cases,correlation,verification,policy}/` (except routes.ts), and the legacy
`apps/api/src/station/**` + `apps/api/src/stream/**` (migrate, don't delete yet).

## Read
- `S1-core.md` (ALL of it — §5 defects #1–#27 are your bug list; §8 KEEP/REWORK; §9 boundaries). Reproduction probe
  described in §1 (dishwasher+oven merge; "wifi is back" confirming the gas-smell case).
- Blueprint A-006, A-012..A-016, A-019..A-021, A-023, P-003, SEC-002. ADR 0002, 0003. Contracts: `case-state.ts`
  (`CASE_TRANSITIONS`, `LEGACY_STATUS_MAPPING`, `mapLegacyStatus`), `action-state.ts`, `entities/case`, `escalation`,
  `scopes.ts`, `projections/staff` (OperationsRow, CaseWorkspace, TimelineItem, ApprovalCard), `events`.

## Build
1. **Domain (packages/tickets)**: add `problemId` (Problem entity distinct from Case and Incident — one case can hold
   several problems; one incident links several cases); adopt the contract case state machine (`new → investigating →
   executing → waiting → needs_human → verifying → resolved|failed|cancelled`) with every non-terminal state requiring a
   `nextEvent`; replace `ActionExecuted` with the A-008 lifecycle events (proposed/authorized/execution_started/
   confirmed/failed/unknown; confirmed needs ToolReceipt or typed HumanAssertion); **remove `bot` from fix confirmation**
   (bot may only report `FixReported`); resolution only via `verifying` + Resolution. Replay of existing event streams must
   still work (upcast legacy events via the contract mappings). Update the 265 tests: keep intent, change expectations
   where the blueprint demands, explain each in the report.
2. **Correlation service** `apps/api/src/correlation/service.ts`: `correlate(ctx, signal)` using problem fingerprints
   (object/equipment id, location, symptom, time window) + explicit decision `new_problem|same_problem|related` with an
   explanation; NO category-only joins, NO `?? open[0]`, NO "most recent open ticket" defaulting; a state-changing guest
   intent that doesn't name a problem → clarification required. Interface accepts W2's `interpretTurn` output shape (define
   a port type; fake it in tests). Incident correlation by shared building system with explanation + unlink.
3. **Case service** `apps/api/src/cases/service.ts`: `CaseService.execute(ctx, caseId, command, {ifMatch})` as the only
   writer (wraps decide/evolve), optimistic concurrency via event-store stream versions (no in-process `#serial`);
   projections `operationsRows(query)` (filters: needs_me, ai_managing, waiting, sla_risk, property/building/team/type;
   sort; cursor), `workspace(caseId)`, `timeline(caseId, cursor)`, `guestCaseOf(case)` (guest-safe: no internal notes,
   vendor details, reasoning). Avoid O(all events) replays: maintain a case snapshot/read-model table (coordinate schema
   with W1 by putting your read-model tables in `apps/api/src/cases/schema.ts` + your own migration file — tell the
   manager the migration number you used).
4. **Verification service**: per-problem-type verifiers (heating needs confirmed repair receipt or guest confirmation or
   human override; "message sent" never resolves).
5. **Policy service** `apps/api/src/policy/service.ts`: `authorize(ctx, {tool, input, case}) → PolicyDecision` from
   `ACTION_POLICY`/tiers (safe_auto/auto_notify/approval/human_only/forbidden), versioned policy id recorded; learning can
   rank but never widen authority (A-023, `NEVER_AUTO_ACTION_TYPES`); `scopesFor(principal)` role→scope matrix for the 56
   scopes (SEC-002); approval cards (A-019) with action, impact, evidence ids, policy reason, alternatives, cost, expiry.
6. **Regression tests** reproducing S1's probe: dishwasher + oven on one reservation → two problems; "wifi is back" never
   touches the oven/gas case; bot cannot confirm a fix; resolved unreachable without verifying.

## Report → `reports/W3a-cases.md`
