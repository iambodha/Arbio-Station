GATE: FAIL

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---:|---|---|---|---|
| 75 | AIK_js_prototype_pollution_recursive_func_call | packages/contracts/src/api/openapi.ts:304 | NEW | Added file; flagged assignment is added by this diff. Likely false positive: name comes from fixed local ERROR_RESPONSES values, not user input. Retained as NEW under the requested numeric gate. |
| 36 | AIKIDO-2026-875097 | pnpm-lock.yaml:1915 | PRE-EXISTING | es-module-lexer 2.3.2; same advisory/version in BEFORE baseline (line 1881). Package entry is unchanged context, not an added line. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | pnpm-lock.yaml:2425 | PRE-EXISTING | raw-body 3.0.2; same advisory/version in BEFORE baseline (line 2391). Package entry is unchanged context, not an added line. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | pnpm-lock.yaml:2769 | PRE-EXISTING | yargs 18.0.0; same advisory/version in BEFORE baseline (line 2730). Package entry is unchanged context, not an added line. Scanner recommends 18.1.0. |

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree/root: D:\Arbio-Station\.wt\w0-contracts. Branch: rb/w0-contracts.
HEAD: f765b94bcbe0abe26fdcae0ebf1743434893d29d.
rebuild and merge base: 700049fd1dea4acf8b90b6ae3f580fff72af9d43.
BEFORE comparison: D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md (baseline revision c3401bffbd1bbcebdc65ecc875844dd181723030).

Gate decision: one NEW finding scores >= 70. No false-positive exception was applied to the requested gate.

Evidence and triage

- git diff --name-only rebuild...HEAD returned 72 paths. All still exist; git diff --numstat reported no binaries. No deleted files. Excluded pnpm-lock.yaml from source scanning; retained Markdown and .gitignore because the brief excludes only deleted/binary/lockfiles.
- aikido_scan_paths used the absolute root above and repository_name iambodha/Arbio-Station: batch 1 returned scanned_files=50, skipped_paths=[], one score-75 finding; batch 2 returned scanned_files=21, skipped_paths=[], issues=[].
- Batch 1 also returned isError=true with an IaC/Checkov failure: ValueError: path is on mount 'D:', start on mount 'C:' while processing Dockerfile, followed by NameError: name 'exit' is not defined. That response explicitly states no IaC results are included. Its SAST finding is preserved.
- Retried the first batch excluding Dockerfile (49 files): isError=false, scanned_files=49, skipped_paths=[], the same single score-75 finding, no reported engine errors. Deduplicated that repeated finding in the table. Dockerfile was submitted, but its IaC analysis remains incomplete due to the scanner environment error.
- aikido_oss_dependency_scan used paths [package.json, pnpm-lock.yaml], the same absolute root and repository name. isError=false; exactly the three advisory results listed above. Dependency responses supply no line numbers: table locations identify current package declarations, matched to the BEFORE baseline.
- git diff rebuild...HEAD -- packages/contracts/src/api/openapi.ts shows a newly added 415-line file, including flagged line 304. ERROR_RESPONSES is a fixed local literal (lines 113-128); buildOpenApiDocument iterates Object.entries(ERROR_RESPONSES) at line 303. The reported prototype-pollution sink therefore has no demonstrated user-controlled key. This is a triage assessment, not a scanner suppression or exploit confirmation.
- git diff rebuild...HEAD -- pnpm-lock.yaml was reviewed. The three flagged package declaration lines are not added; git show rebuild:pnpm-lock.yaml confirms the same versions. New workspace importer and yaml 2.9.1 entries do not create a new advisory in this scan.
- Initial and final git status --porcelain were empty; HEAD remained unchanged. No repository edits, commits, branch changes, pushes, installs, or tests. This requested report is the only written artifact.

Coverage limits: reported scanned counts establish accepted files, not parser/rule coverage for every file type. This is a local branch-diff scan, not a full-repository rescan or dynamic security assessment. Baseline findings outside the scanned diff are not claimed resolved. Dockerfile IaC coverage is incomplete as described above. No secret values are included.

Exact source scan batches

Batch 1 (50 files; retry uses this list without Dockerfile):

```text
Dockerfile
apps/api/package.json
apps/api/src/agent/routes.ts
apps/api/src/app.ts
apps/api/src/cases/routes.ts
apps/api/src/context/routes.ts
apps/api/src/conversations/routes.ts
apps/api/src/correlation/routes.ts
apps/api/src/errors.ts
apps/api/src/guest/routes.ts
apps/api/src/history/routes.ts
apps/api/src/intake/routes.ts
apps/api/src/integrations/routes.ts
apps/api/src/jobs/routes.ts
apps/api/src/platform/routes.ts
apps/api/src/policy/routes.ts
apps/api/src/security/origin.ts
apps/api/src/tools/routes.ts
apps/api/src/v1/kit.ts
apps/api/src/v1/router.ts
apps/api/src/verification/routes.ts
apps/api/test/v1-routes.test.ts
docs/adr/0001-layers-and-authority.md
docs/adr/0002-case-problem-incident.md
docs/adr/0003-action-lifecycle-and-receipts.md
docs/adr/0004-durable-jobs.md
docs/adr/0005-api-conventions.md
docs/adr/0006-runtime-modes.md
docs/api/openapi.yaml
docs/architecture/ownership.md
packages/contracts/.gitignore
packages/contracts/biome.json
packages/contracts/package.json
packages/contracts/scripts/gen-openapi.ts
packages/contracts/scripts/render.ts
packages/contracts/src/action-state.ts
packages/contracts/src/actor.ts
packages/contracts/src/api/bodies.ts
packages/contracts/src/api/conventions.ts
packages/contracts/src/api/openapi.ts
packages/contracts/src/api/operations.ts
packages/contracts/src/api/pages.ts
packages/contracts/src/api/streams.ts
packages/contracts/src/case-state.ts
packages/contracts/src/entities/action.ts
packages/contracts/src/entities/agent.ts
packages/contracts/src/entities/case.ts
packages/contracts/src/entities/conversation.ts
packages/contracts/src/entities/evidence.ts
packages/contracts/src/entities/stay.ts
```

Batch 2 (21 files):

```text
packages/contracts/src/escalation.ts
packages/contracts/src/events.ts
packages/contracts/src/ids.ts
packages/contracts/src/index.ts
packages/contracts/src/pagination.ts
packages/contracts/src/primitives.ts
packages/contracts/src/problem-details.ts
packages/contracts/src/projections/guest.ts
packages/contracts/src/projections/staff.ts
packages/contracts/src/registry.ts
packages/contracts/src/runtime.ts
packages/contracts/src/scopes.ts
packages/contracts/src/tools.ts
packages/contracts/test/events-tools.test.ts
packages/contracts/test/openapi.test.ts
packages/contracts/test/shapes.test.ts
packages/contracts/test/state-machines.test.ts
packages/contracts/tsconfig.browser.json
packages/contracts/tsconfig.build.json
packages/contracts/tsconfig.json
packages/contracts/vitest.config.ts
```

