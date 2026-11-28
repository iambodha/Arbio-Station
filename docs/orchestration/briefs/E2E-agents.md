# Brief E2E — Playwright persona agents: guests + support staff exercising the whole local stack

Worktree `D:\Arbio-Station\.wt\e2e`, branch `rb/e2e` (from `main` once wave 2 merged). Owns `e2e/**` (new),
`evals/**` (new), root `playwright.config.ts`, and the `e2e`/`evals` scripts in root package.json (coordinate: additive only).

## Read
Blueprint "Required workflow contracts" table + the hosted-pilot scenario (lock battery → voice → evidence → approval →
receipt → guest update → verification); `orchestration/salvage/scripts/testing-agents/{types,scenarios,virtual-mic}.ts`
(S01–S14 enrichments, mustDo/mustNotDo, forbidden-code collector — reuse); `reports/S4-health.md` (how the stack runs);
all W* reports for what exists; `docs/tooling.md` (`pnpm dev`).

## Build
1. `pnpm e2e:stack` boots API (DEMO_MODE, in-memory or temp PGlite, data pack imported, all adapters simulated) + worker + web
   on fixed test ports, waits for readiness, tears down cleanly (Windows-safe).
2. **Persona agents** (Playwright, deterministic scripts — no real LLM; use the LLM FakeProvider mode):
   - Guest personas (web portal + typed Station chat): report heating failure; report a second distinct problem (lock) in the
     same stay → must stay separate; send a duplicate/replayed message → one turn; say "wifi is back" while an oven/gas case
     is open → must not close the wrong case; request late checkout; try to read another guest's case by id → 404.
   - Support persona (staff app, real API mode, demo login with TOTP helper): sees cases in the operations sheet, filters
     "Needs me", opens the workspace, sees evidence with sources that open, approves a pending action, sees the receipt and the
     case move to verifying, asks the copilot a question and gets a cited answer, corrects Station (feedback recorded).
   - Proactive: advance demo clock → lock-battery detector creates a case before any guest complaint; later guest report
     enriches the same problem.
3. **Invariant checks after every scenario** (fail the run): no duplicate problem; no case resolved without verification; no
   action confirmed without receipt; no access code / Wi-Fi password in any guest-visible page, API response for guest scope,
   log file, or SSE frame (forbidden-value collector); every guest-visible "submitted" claim backed by a 202 ACK; staff UI shows
   `simulated` badges for adapters.
4. Evals: `evals/scenarios/S01..S14` fixtures + a runner producing a scorecard JSON/markdown (duplicate rate, false resolution,
   action confirmation rate, handoff rate) → `evals/results/latest.md`.
5. **Run it.** For every failure: diagnose root cause, fix it (you may fix bugs anywhere — keep fixes minimal, each in its own
   commit with the failing scenario named), re-run until green. List every bug found + fix in the report.
Report → `reports/E2E-agents.md` with the final scorecard and screenshots path (`e2e/artifacts/`, gitignored except a
few key screenshots under `docs/screens/`).
