# Brief W-tooling — Repo verification, CI and Windows fixes

Worktree: `D:\Arbio-Station\.wt\w-tooling`, branch `rb/w-tooling` (from `rebuild` = origin/integration c3401bf).
Commit in small steps. Do NOT push. Another agent (W0) is concurrently creating `packages/contracts`, `docs/api`,
`docs/adr`, and `apps/api/src/v1/` + module folders — do NOT touch those paths.

## Read first
- `D:\Arbio-Station\orchestration\reports\S3-web.md` section "WIP classification table" (groups 1 and parts of the others)
- `D:\Arbio-Station\orchestration\reports\S1-core.md` §1 (build/test evidence; PGlite hook timeouts)
- Blueprint R-007, R-009, R-010, O-006, SEC-003 in `D:\Arbio-Station\orchestration\blueprint.md`
- The saved WIP: `git show wip/integration-uncommitted-2026-11-28` is available in this repo
  (`git log --all` / `git branch -a` — it is a local branch of the repo at D:\Arbio-Station\integration; if it is not
  visible from this worktree, use `git -C D:\Arbio-Station\integration diff b9fb4ad wip/integration-uncommitted-2026-11-28 -- <path>`).

## Do
1. Salvage the Windows/test portability fixes from the WIP (adapt to current code, don't overwrite newer work):
   `apps/api/test/zen-start.test.ts` CRLF split; `apps/api/vitest.config.ts` hookTimeout (use 120000) + sane maxWorkers;
   `apps/voice/packages/core/src/store.test.ts` POSIX-mode skip on win32; `scripts/e2e-local.ts` Windows spawn fix;
   `apps/web/vite.config.ts` `fileURLToPath` for alias paths (keep current shim aliases).
2. Root scripts: `pnpm verify` = build + typecheck + lint + test for ALL workspace packages that exist, including web build
   (`pnpm --filter @arbio-station/web build`) and a future `@arbio-station/contracts` (use a filter glob or `-r` so new packages
   are included automatically). `pnpm dev` = one command that starts api + web + voice together (use a tiny node script with
   prefixed output, or `concurrently` if already a dep; otherwise write a minimal script — no new heavy deps).
3. Env: make sure `.env.example` documents every variable read by api/voice/web (grep `process.env`, `import.meta.env`,
   the api's zod env in `apps/api/src/env.ts`, voice `config.ts`). Add `scripts/check-env.ts` that validates a `.env`
   against the example (no secret values printed). Never commit a real `.env`.
4. CI: `.github/workflows/ci.yml` running install (pnpm, Node 24), `pnpm verify`, on push/PR to `main` and `rebuild`.
5. Node: local machine has Node 22.23.2, repo wants 24.x. Make sure everything works on 22 too (engines `>=22`), note it.
6. Run `pnpm install` and `pnpm verify`; fix only tooling/test-harness problems you find; list any real product failures
   (don't fix product code).

## Report → `D:\Arbio-Station\orchestration\reports\W-tooling.md`
Commits made, commands + results (tail of output), remaining failures with root cause.
