# Brief W-integrate-w2 — merge the intelligence layer onto main and make it green

Worktree `D:\Arbio-Station\.wt\integrate-w2`, branch `rb/integrate-w2` (from `main` = contracts v1 + Express shell + staff UI).
Commit; do NOT push. Other integration agents run in parallel on `rb/integrate-w3a` (operations core) — do NOT touch
`packages/tickets/**`, `apps/api/src/{cases,correlation,verification,policy,station}/**`, migrations, or any `routes.ts`.

1. `git merge --no-ff rb/w2-intelligence` (LLM gateway `apps/api/src/llm/**`, `apps/api/src/agent/**` except routes.ts, W2-fix1
   security fixes). It was built on W0 BEFORE W0b/W0-fix1: adapt to the final contracts — events need `eventId/resource/action`
   (`eventEnvelope()`), `{data, meta}` pages, literal stream types (`AgentStreamEvent`), successful-receipt-only ExecutionProof.
   Keep its ports + fakes as they are (real-service wiring happens after W1/W3a land on main).
2. Lockfile: `@google/genai` / `openai` deps — run `pnpm install`, keep frozen-lockfile installs working.
3. `pnpm verify` green; all 23 `test/agent/review.test.ts` regression tests + the 66 W2 tests pass.
Report → `D:\Arbio-Station\orchestration\reports\W-integrate-w2.md`.
