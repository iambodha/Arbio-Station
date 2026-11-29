# Brief W-integrate-w3a — merge the operations core onto main (contracts v1) and make it green

Worktree `D:\Arbio-Station\.wt\integrate-w3a`, branch `rb/integrate-w3a` (from `main` = contracts v1 + staff UI + docs).
Commit; do NOT push. Another integration agent is merging the Express shell onto main in parallel (`rb/integrate1`); do NOT
touch `apps/api/src/{app.ts,http/**,v1/**}` or any `routes.ts`.

1. `git merge --no-ff rb/w3a-cases` (operations aggregate + Case/Correlation/Verification/Policy services + fixes). It was built
   on W0 BEFORE W0b + W0-fix1: adapt to the final contracts — events now REQUIRE `eventId/resource/action` (use
   `eventEnvelope()` from contracts), lists use `{data, meta}` (`pageOf()`), ExecutionProof accepts only successful receipts,
   literal stream types. W3a added `approval.vote_recorded` + nullable `ApprovalCard.impact` to contracts — reconcile with
   main's contracts, regenerate `docs/api/openapi.yaml` (if tsx can't start use the esbuild workaround in
   `reports/W0b-contract-followups.md`).
2. **Migration**: move `apps/api/src/cases/migrations/0031_cases.sql` into the real Drizzle chain as the next number after
   main's last migration (main has 0000-0003; W1's 0004/0005 are NOT merged yet — use `0004_cases.sql` now and note in the
   report that W1's migrations must renumber after it), add the journal entry, make `createTestDatabase` + production migrate
   apply it, delete the stray copy. Keep W3a's DB tests green.
3. `pnpm install`, `pnpm verify` green. Report → `D:\Arbio-Station\orchestration\reports\W-integrate-w3a.md`.
