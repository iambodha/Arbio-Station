# Brief W-tooling-fix1 — address security gate + review nits on rb/w-tooling

Worktree: `D:\Arbio-Station\.wt\w-tooling` (branch `rb/w-tooling`). Edit files; the manager commits (your sandbox cannot
write the git index — just leave changes in the working tree and list them in the report).

Inputs: `D:\Arbio-Station\orchestration\reports\Q-W-tooling.md` (Aikido gate FAIL) and `reports\R-W-tooling.md` (review nits).

Do:
1. `.github/workflows/ci.yml`: pin EVERY `uses:` action to a full 40-char commit SHA with a trailing `# vX.Y.Z` comment
   (look the SHAs up from the official repos' release tags, e.g. `gh api repos/pnpm/action-setup/git/ref/tags/v4.x.x`
   or `git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag>`; dereference annotated tags to the commit).
   Add `persist-credentials: false` to `actions/checkout`. Keep `permissions: contents: read`.
2. Node floor: change engines/docs from `>=22` to `>=22.7` (required by `--experimental-transform-types` in check-env).
3. `scripts/dev.mjs` + `scripts/e2e-local.ts`: on shutdown, race child exit with a 5 s timeout then force-kill
   (`SIGKILL` / `taskkill /F /T`), and make temp-credential cleanup run in a `finally` regardless.
4. Add `node --check scripts/dev.mjs` and the check-env syntax check to `pnpm verify` (a `verify:scripts` step).
5. Run `pnpm verify` (use the same temp pnpm store as before if needed) and paste the tail.
Report → `D:\Arbio-Station\orchestration\reports\W-tooling-fix1.md`.
