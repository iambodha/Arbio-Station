GATE: FAIL

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---:|---|---|---|---|
| 70 | AIK_yaml_github-workflow-action-commit-hash | `.github/workflows/ci.yml:18` | NEW | Added line uses pnpm/action-setup@v4 without a commit hash. Pin the action to a reviewed full commit SHA. This finding fails the >= 70 gate. |
| 30 | AIK_yaml_actions_checkout_persist_credentials | `.github/workflows/ci.yml:17` | NEW | Added checkout step relies on default credential persistence. Set persist-credentials: false when subsequent steps do not require authenticated Git operations. |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/store.test.ts:40` | PRE-EXISTING | Baseline line 40; flagged readFileSync line unchanged. |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/store.test.ts:58` | PRE-EXISTING | Baseline line 57; flagged readFileSync line unchanged, shifted by one added line. |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/store.test.ts:61` | PRE-EXISTING | Baseline line 60; flagged writeFileSync line unchanged, shifted by one added line. |
| 70 | AIK_ts_generic_path_traversal | `apps/web/vite.config.ts:46` | PRE-EXISTING | Baseline line 45; flagged writeFileSync(file, markdown) unchanged, shifted by added import. Alias conversion changes do not add this sink. |
| 36 | AIKIDO-2026-875097 | `pnpm-lock.yaml:1881` | PRE-EXISTING | Same baseline advisory and es-module-lexer 2.3.2; lockfile unchanged. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | `pnpm-lock.yaml:2391` | PRE-EXISTING | Same baseline advisory and raw-body 3.0.2; lockfile unchanged. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | `pnpm-lock.yaml:2730` | PRE-EXISTING | Same baseline advisory and yargs 18.0.0; lockfile unchanged. Scanner recommends 18.1.0. |

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree: D:\Arbio-Station\.wt\w-tooling. Branch: rb/w-tooling.
HEAD: 3ac494d5d5e2f036c004e5ea7c6737fc634a4662.
Comparison: rebuild...HEAD; rebuild and BEFORE baseline revision: c3401bffbd1bbcebdc65ecc875844dd181723030.
Baseline: D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md.

Evidence and coverage:

- git diff --name-only rebuild...HEAD returned 18 changed files. All exist; git diff --numstat reported numeric text counts for every file. No deleted files, binaries or changed lockfiles were excluded.
- aikido_scan_paths called once with all 18 files (batch <= 50), root set to the absolute worktree path and repository_name iambodha/Arbio-Station. Result: scanned_files=18, skipped_paths=[], six findings, no tool error.
- Package manifests changed, so aikido_oss_dependency_scan was also called on package.json and pnpm-lock.yaml with the same root/repository. Result: three findings, no tool error.
- Total: nine returned findings; two NEW (scores 70 and 30), seven PRE-EXISTING. One NEW finding has score >= 70.
- git diff rebuild...HEAD -- .github/workflows/ci.yml shows the entire 24-line workflow is added, including flagged lines 17 and 18.
- git diff rebuild...HEAD -- apps/voice/packages/core/src/store.test.ts apps/web/vite.config.ts confirms all four flagged source sinks are unchanged. Baseline matches account for the line shifts listed above.
- git diff rebuild...HEAD -- pnpm-lock.yaml returned no output. Dependency line numbers were located in the current lockfile; the dependency scanner itself did not return line numbers.
- Initial and final pre-report git status --porcelain were empty. No source edits, commits, branch changes or pushes were performed. Only this requested report was written.

Changed files submitted:

```text
.env.example
.githooks/pre-commit
.github/workflows/ci.yml
apps/api/package.json
apps/api/test/zen-start.test.ts
apps/api/vitest.config.ts
apps/voice/package.json
apps/voice/packages/core/src/store.test.ts
apps/voice/packages/providers/src/__tests__/voice-context.test.ts
apps/web/package.json
apps/web/vite.config.ts
docs/tooling.md
package.json
packages/api-client/package.json
packages/tickets/package.json
scripts/check-env.ts
scripts/dev.mjs
scripts/e2e-local.ts
```

This is a branch-diff gate, not a fresh full-repository assessment. Existing findings outside the scanned files are outside this run's coverage. Findings retain the scanner's numeric scores; no claim of confirmed exploitability is made.

