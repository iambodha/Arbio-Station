# Brief S4 — Survey: build/test health + branch matrix — no source edits

Worktree: `D:\Arbio-Station\.wt\survey-health` (detached at origin/integration c3401bf). Do not commit.

## Goal
Find out, with evidence, what actually runs and what is broken on origin/integration, and produce the
machine-readable branch matrix (blueprint R-001/R-002).

## Do
1. `pnpm install` (Node 22 is installed; package.json wants 24 — note any engine problems; use
   `--config.engine-strict=false` if needed). Then run, capturing output tails to
   `D:\Arbio-Station\orchestration\logs\S4-*.log`: `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`.
   For each failure, find the root cause (file:line) — do not fix it.
2. Try to start the stack the documented way (`pnpm dev:api`, `pnpm dev:web`, `pnpm dev:voice`; see
   `.env.example`, `docs/`, INTEGRATION.md). Record which start, which ports, which env vars are required,
   which crash. Try `pnpm e2e:local`. Stop every process you start before finishing.
3. Branch matrix: for every remote branch (`git branch -r`), record HEAD sha, ahead/behind vs
   origin/integration, last commit date/subject, changed top-level paths vs integration
   (`git diff --stat origin/integration...origin/<b>`), and a one-line verdict
   (incorporated / has unique work / placeholder). Placeholders `development|features|hardware|ticketing`
   each only add a `tasks.md` — include their contents.
4. Root config: `.env.example`, Dockerfile, pnpm-workspace, `.githooks`, CI (if any), SECURITY.md.

## Report → `D:\Arbio-Station\orchestration\reports\S4-health.md`
Sections: Command results table (command | pass/fail | root cause file:line) · How to run the stack
today (ports/env) · Broken features list with evidence · Branch matrix (also write it as JSON to
`D:\Arbio-Station\orchestration\reports\branch-matrix.json`) · Tooling gaps (CI, env validation, R-007/R-010).
