# Brief W-integrate1 — Integrate wave 1 into one green branch (merge queue owner)

Worktree `D:\Arbio-Station\.wt\integrate1`, branch `rb/integrate1` (created from `main`). Commit merges + fixes; do NOT push
(the manager pushes to `main` after the gate).

## Merge, in this order (each `git merge --no-ff <branch>`; resolve conflicts preserving BOTH sides' intent)
1. `rb/w0b-contracts` — W0 contracts + W0b `{data, meta}` envelope/events/voice-contracts rename + W0-fix1 review fixes.
2. `rb/w-express` — Express 5 shell (+ W-express-fix1: SSE backpressure, helmet, page helper via contracts `pageOf()`).
   W-express was built on W0 (pre-W0b): make every list response use the `{data, meta}` envelope; v1-routes tests green.
3. `rb/w1-evidence` — schema (migrations 0004/0005), importer, vault, context + history services.
4. `rb/w3a-cases` — operations aggregate, case/correlation/verification/policy services. **Migration**: W3a wrote
   `apps/api/src/cases/migrations/0031_cases.sql` + `cases/schema.ts` outside the Drizzle migrations folder. Fold it into the
   real migration chain (next number after W1's 0005, e.g. `0006_cases.sql` in `apps/api/drizzle/` with journal entry), make
   sure `createTestDatabase` and production migrate apply it, remove the stray copy, and keep W3a's tests green. Reconcile
   overlapping tables/ids with W1 (tenant ids, reservation/unit refs) — one tenant id scheme (W1's `ten_` from organisationId).
5. `rb/w2-intelligence` — LLM gateway, agent/assembler/planner/runs/copilot.

## Then wire layers together (no HTTP routes yet — wave 2 does routes)
- Implement W2's ports with the real services: `CaseReadPort` ← W3a `CaseService`; `ContextPort`/`HistoryPort` ← W1 services;
  `RunEventSink` ← event store; `ActionProposalPort` ← a thin adapter that calls W3a `policy.authorize` + records an
  `action.proposed` via `CaseService.execute` (W3b will add execution later). Correlation ← W2 `interpretTurn` output.
- Create `apps/api/src/composition.ts` (or extend the existing runtime/bootstrap) that builds all services once with shared
  db/clock/llm and exposes them as `AppDeps` to the module routers. Data pack import on startup in DEMO_MODE / dev.
- Add one **integration test** that goes: import pack → interpret a guest turn ("the heating is broken and the front door
  lock is blinking red") with FakeProvider → correlate → two problems → plan → proposals → policy decisions → case snapshot
  + operations rows show both problems; and the S1 regression ("wifi is back" while an oven/gas case is open → no change
  to the gas case).
- Also fix the 2 load-flaky `review-fixes.test.ts` demo-path tests properly (make them faster/deterministic rather than only
  raising timeouts; keep assertions).
- `pnpm install` (lockfile conflicts → re-run install), `pnpm verify` green. Report → `reports/W-integrate1.md`: merge
  commits, every conflict + how resolved, wiring added, test counts.
