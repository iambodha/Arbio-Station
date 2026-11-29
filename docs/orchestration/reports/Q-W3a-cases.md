GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---|---|---|---|---|
| 36 | AIKIDO-2026-875097 | `pnpm-lock.yaml:1915` | PRE-EXISTING | es-module-lexer 2.3.2; baseline line 1881. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | `pnpm-lock.yaml:2425` | PRE-EXISTING | raw-body 3.0.2; baseline line 2391. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | `pnpm-lock.yaml:2769` | PRE-EXISTING | yargs 18.0.0; baseline line 2730. Scanner recommends 18.1.0. |

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree: `D:\Arbio-Station\.wt\w3a-cases`.
Branch: `rb/w3a-cases`. HEAD: `436b8405ea466f13a4f83eef30b644fef5a0344c`.
Comparison: `f765b94bcbe0abe26fdcae0ebf1743434893d29d...HEAD`; merge-base equals the requested base.

No NEW finding with score >= 70. Source/secrets/IaC scan returned zero issues; dependency scan returned three PRE-EXISTING issues. This is a diff-scoped gate, not a clean full-repository security assessment.

## Coverage and scanner evidence

`git diff --name-only f765b94...HEAD` returned 52 paths. All 52 still exist and are text files according to existence checks and `git diff --numstat`; no deleted, binary, or lockfile paths required exclusion.

Called `aikido_scan_paths` in two batches (50 and 2), using root `D:\Arbio-Station\.wt\w3a-cases` and repository_name `iambodha/Arbio-Station`.
Returned evidence:
- Batch 1: `{"issues":[],"scanned_files":50,"skipped_paths":[]}`.
- Batch 2: `{"issues":[],"scanned_files":2,"skipped_paths":[]}`.
- Both calls returned `isError: false`.

Because `packages/tickets/package.json` changed, called `aikido_oss_dependency_scan` on root `package.json` and `pnpm-lock.yaml`, using the same root and repository name. Returned three advisories listed above and `isError: false`. The dependency tool did not provide line numbers; the table uses current lockfile package declaration lines verified with `rg -n`.

## Baseline and diff classification

Compared against `D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md` (baseline revision `c3401bffbd1bbcebdc65ecc875844dd181723030`).

All three dependency advisory IDs, scores, packages, and versions exactly match that BEFORE baseline. `git diff f765b94...HEAD -- pnpm-lock.yaml` returned no output: none of the flagged package lines is added by this diff. The root `package.json` is also unchanged. The changed package manifest adds the workspace dependency alias `@arbio-station/contracts-core` only. Therefore each returned finding is PRE-EXISTING. No source finding required an added-line check.

Existing baseline findings in unchanged source files fall outside this changed-file scan; their absence from these scan results does not establish remediation.

## Submitted source paths

Batch 1 (50 files):
- `apps/api/src/cases/index.ts`
- `apps/api/src/cases/migrations/0031_cases.sql`
- `apps/api/src/cases/projections.ts`
- `apps/api/src/cases/schema.ts`
- `apps/api/src/cases/service.ts`
- `apps/api/src/correlation/index.ts`
- `apps/api/src/correlation/service.ts`
- `apps/api/src/policy/index.ts`
- `apps/api/src/policy/service.ts`
- `apps/api/src/station/demo.ts`
- `apps/api/src/station/projector.ts`
- `apps/api/src/station/station.ts`
- `apps/api/src/verification/index.ts`
- `apps/api/src/verification/service.ts`
- `apps/api/test/cases/fixtures.ts`
- `apps/api/test/cases/legacy-regression.test.ts`
- `apps/api/test/cases/service.test.ts`
- `apps/api/test/demo.test.ts`
- `apps/api/test/review-fixes.test.ts`
- `packages/tickets/package.json`
- `packages/tickets/src/agent/intents.ts`
- `packages/tickets/src/agent/learning.ts`
- `packages/tickets/src/core/decide-access.ts`
- `packages/tickets/src/core/decide-actions.ts`
- `packages/tickets/src/core/decide.ts`
- `packages/tickets/src/core/evolve.ts`
- `packages/tickets/src/core/redact.ts`
- `packages/tickets/src/demo/script.ts`
- `packages/tickets/src/domain/case.ts`
- `packages/tickets/src/domain/commands.ts`
- `packages/tickets/src/domain/events.ts`
- `packages/tickets/src/index.ts`
- `packages/tickets/src/operations/legacy.ts`
- `packages/tickets/src/operations/model.ts`
- `packages/tickets/src/service/case-service.ts`
- `packages/tickets/test/agent/intents.test.ts`
- `packages/tickets/test/agent/learning.test.ts`
- `packages/tickets/test/approved-by.test.ts`
- `packages/tickets/test/backup-code.test.ts`
- `packages/tickets/test/case-lifecycle.test.ts`
- `packages/tickets/test/detectors.test.ts`
- `packages/tickets/test/execution-proof.ts`
- `packages/tickets/test/operations.test.ts`
- `packages/tickets/test/policy.test.ts`
- `packages/tickets/test/scenarios/s01.mapping.ts`
- `packages/tickets/test/scenarios/s05.test.ts`
- `packages/tickets/test/scenarios/s06.mapping.ts`
- `packages/tickets/test/scenarios/s06.test.ts`
- `packages/tickets/test/scenarios/s08.test.ts`
- `packages/tickets/test/scenarios/s12.test.ts`

Batch 2 (2 files):
- `packages/tickets/test/subticket-lifecycle.test.ts`
- `packages/tickets/tsconfig.json`

## Read-only verification

Initial and final pre-report `git status --porcelain` were empty. No repository files edited, commits created, branches changed, or pushes performed. Only this requested report was written outside the worktree. No secret values included.

