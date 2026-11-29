# Brief — Code review of a workstream branch (reviewer agent)

You are the REVIEWER (a different vendor than the builder). Read-only: do not commit or edit source.
Review the branch named below against its brief and the architecture rules, and produce a merge verdict.

## Inputs
- Worktree: the branch is checked out in your current directory. Diff: `git diff f765b94...HEAD` and `git log f765b94..HEAD` (branch base is the W0 commit f765b94). Focus: secret scrubbing completeness against every S5 location (reports/S5-data.md), vault encryption/key handling, tenant isolation (composite keys), visibility filtering BEFORE return, FTS correctness on PGlite + Postgres, migration safety (0004/0005).
- Builder's brief: `D:\Arbio-Station\orchestration\briefs\W1-evidence.md`
- Builder's report: `D:\Arbio-Station\orchestration\reports\W1-evidence.md`
- Architecture: `D:\Arbio-Station\orchestration\ARCHITECTURE_PLAN.md` (Integration discipline section)

## Check
1. Correctness bugs (logic, error handling, races, Windows/Linux portability, process cleanup).
2. Does it do what the brief asked, without scope creep or touching paths it was told not to touch?
3. Security: secrets in code/logs, unsafe spawn/shell use, path traversal, permissive CI permissions, PII in logs.
4. Tests: are the changes covered; were assertions weakened or tests skipped to make things pass? (Flag any skip/timeout
   increase and say whether it is justified.)
5. Re-run the relevant verification yourself where feasible (e.g. `pnpm install` then `pnpm verify` or the targeted
   package tests) and paste the result tail.

## Report → `D:\Arbio-Station\orchestration\reports\R-W1-evidence.md`
Verdict line first: `VERDICT: APPROVE` | `VERDICT: APPROVE WITH NITS` | `VERDICT: CHANGES REQUIRED`.
Then findings table: severity (blocker/major/minor/nit) | file:line | issue | suggested fix. Then verification evidence.


