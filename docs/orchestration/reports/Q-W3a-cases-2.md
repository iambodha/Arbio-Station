GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---:|---|---|---|---|
| 36 | AIKIDO-2026-875097 | pnpm-lock.yaml:1915 | PRE-EXISTING | es-module-lexer 2.3.2; same advisory/package/version as BEFORE baseline. Package entry unchanged from f765b94. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | pnpm-lock.yaml:2425 | PRE-EXISTING | raw-body 3.0.2; same advisory/package/version as BEFORE baseline. Package entry unchanged from f765b94. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | pnpm-lock.yaml:2769 | PRE-EXISTING | yargs 18.0.0; same advisory/package/version as BEFORE baseline. Package entry unchanged from f765b94. Scanner recommends 18.1.0. |

No NEW finding with score >= 70. No source/secrets/IaC findings returned.

## Scope and evidence

- Date: 2026-11-29. Repository: iambodha/Arbio-Station.
- Root: D:\Arbio-Station\.wt\w3a-cases; branch: rb/w3a-cases.
- HEAD: 8298ae2da8a2f70778df1e315b129a750b930b2f.
- Diff command: `git diff --name-only f765b94...HEAD`: 61 changed files; all exist; no deleted or binary files. Excluded pnpm-lock.yaml from source scanning and scanned it separately for dependencies.
- `aikido_scan_paths`: two batches, 50 and 10 files, root above and repository_name iambodha/Arbio-Station. Responses: `{"issues":[],"scanned_files":50,"skipped_paths":[]}` and `{"issues":[],"scanned_files":10,"skipped_paths":[]}`.
- Dependency scan triggered by changes to packages/contracts/package.json, packages/tickets/package.json and pnpm-lock.yaml. `aikido_oss_dependency_scan` received root package.json and pnpm-lock.yaml; returned the three findings tabulated above, with no tool errors.
- Compared with D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md (baseline revision c3401bffbd1bbcebdc65ecc875844dd181723030). All three advisory IDs, scores, package names and versions match.
- `git diff --unified=0 f765b94...HEAD -- pnpm-lock.yaml` only removes the contracts package's workspace tickets dependency at old lines 243-245 and adds the tickets package's workspace contracts-core dependency at new lines 265-267. None of the flagged package/version entries is added or modified. `git show f765b94:pnpm-lock.yaml` confirms all three entries at the same lines as HEAD.
- Dependency tool reports file only, not line numbers. Table lines are independently located package declarations at HEAD; BEFORE baseline line numbers differ.
- Initial and final pre-report `git status --porcelain` were empty. No repository edits, commits, branch changes, pushes, installs or tests. Only this requested report is written.

## Submitted source paths

Batch 1 (50 files):

```text
apps/api/src/cases/index.ts
apps/api/src/cases/migrations/0031_cases.sql
apps/api/src/cases/projections.ts
apps/api/src/cases/schema.ts
apps/api/src/cases/service.ts
apps/api/src/correlation/index.ts
apps/api/src/correlation/service.ts
apps/api/src/policy/index.ts
apps/api/src/policy/service.ts
apps/api/src/station/demo.ts
apps/api/src/station/projector.ts
apps/api/src/station/station.ts
apps/api/src/verification/index.ts
apps/api/src/verification/service.ts
apps/api/test/cases/fixtures.ts
apps/api/test/cases/legacy-regression.test.ts
apps/api/test/cases/service.test.ts
apps/api/test/demo.test.ts
apps/api/test/review-fixes.test.ts
docs/api/openapi.yaml
packages/contracts/package.json
packages/contracts/src/events.ts
packages/contracts/src/projections/staff.ts
packages/tickets/CONTRACT.md
packages/tickets/RULES.md
packages/tickets/package.json
packages/tickets/src/agent/intents.ts
packages/tickets/src/agent/learning.ts
packages/tickets/src/core/decide-access.ts
packages/tickets/src/core/decide-actions.ts
packages/tickets/src/core/decide.ts
packages/tickets/src/core/evolve.ts
packages/tickets/src/core/redact.ts
packages/tickets/src/demo/script.ts
packages/tickets/src/domain/case.ts
packages/tickets/src/domain/commands.ts
packages/tickets/src/domain/events.ts
packages/tickets/src/index.ts
packages/tickets/src/operations/legacy.ts
packages/tickets/src/operations/model.ts
packages/tickets/src/service/case-service.ts
packages/tickets/test/agent/intents.test.ts
packages/tickets/test/agent/learning.test.ts
packages/tickets/test/approved-by.test.ts
packages/tickets/test/backup-code.test.ts
packages/tickets/test/case-lifecycle.test.ts
packages/tickets/test/contracts-events-tools.test.ts
packages/tickets/test/contracts-state-machines.test.ts
packages/tickets/test/detectors.test.ts
packages/tickets/test/execution-proof.ts
```

Batch 2 (10 files):

```text
packages/tickets/test/operations.test.ts
packages/tickets/test/policy.test.ts
packages/tickets/test/scenarios/s01.mapping.ts
packages/tickets/test/scenarios/s05.test.ts
packages/tickets/test/scenarios/s06.mapping.ts
packages/tickets/test/scenarios/s06.test.ts
packages/tickets/test/scenarios/s08.test.ts
packages/tickets/test/scenarios/s12.test.ts
packages/tickets/test/subticket-lifecycle.test.ts
packages/tickets/tsconfig.json
```

## Limits

This is a branch-diff scanner gate, not a whole-repository security certification. Baseline findings in unchanged source files were outside this scan's scope and are not claimed resolved. Aggregate scanned-file counts and empty skipped_paths confirm tool acceptance, not analysis support for every file type. No dynamic exploit validation was performed. No secret values are included.

