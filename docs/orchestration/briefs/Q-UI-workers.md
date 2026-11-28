# Brief â€” Aikido security gate on a branch diff â€” READ-ONLY

Worktree: current directory (branch `UI_for_workers (detached)`). Do not edit or commit.
1. `git diff --name-only c3401bf...HEAD` â†’ list changed files that still exist (skip deleted, binary, lockfiles).
2. Call the Aikido MCP tool `aikido_scan_paths` (root = this worktree absolute path, repository_name `iambodha/Arbio-Station`)
   on those files in batches of â‰¤ 50. If `pnpm-lock.yaml` or any `package.json` changed, also run `aikido_oss_dependency_scan`
   on root `package.json` + `pnpm-lock.yaml`.
3. Compare with the BEFORE baseline `D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md`: classify each finding as
   NEW (introduced by this diff â€” check with `git diff c3401bf...HEAD -- <file>` whether the flagged line is added) or PRE-EXISTING.
Report â†’ `D:\Arbio-Station\orchestration\reports\Q-UI-workers.md`, first line `GATE: PASS` (no NEW finding with score â‰¥ 70) or
`GATE: FAIL`, then a table: score | rule | file:line | NEW/PRE-EXISTING | note. Never print secret values.

