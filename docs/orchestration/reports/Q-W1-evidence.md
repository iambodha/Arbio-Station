GATE: FAIL

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---|---|---|---|---|
| 85 | AIK_ts_sql_injection_template_literal | apps/api/src/context/service.ts:362 | NEW | Flagged line is added. Raw SQL interpolates numeric values from the fixed TIERS object (lines 158–166); appears to be a scanner false positive on inspection, but remains NEW for the requested score-based gate. |
| 70 | AIK_ts_generic_path_traversal | apps/api/src/data/import/importer.ts:86 | NEW | Flagged line is added. readChecksums reads a fixed PACK_FILE_NAMES entry under the supplied dataDir; CLI obtains dataDir from ARBIO_DATA_DIR or its default. Operator-controlled file import; no remote exploit demonstrated. |
| 85 | AIK_ts_sql_injection_template_literal | apps/api/src/db/evidence-schema.ts:51–58 | NEW | Flagged lines are added. ftsOf builds schema SQL from static column/weight call sites and fixed FTS_CONFIGS. Appears to be a scanner false positive on inspection; gate classification retained. |
| 85 | AIK_ts_sql_injection_template_literal | apps/api/src/db/evidence-schema.ts:105 | NEW | Flagged line is added. inList is private and its call sites supply fixed column names and enum constants for schema constraints. Appears to be a scanner false positive on inspection; gate classification retained. |
| 36 | AIKIDO-2026-875097 | pnpm-lock.yaml:1915 | PRE-EXISTING | es-module-lexer 2.3.2; same advisory/version/score as BEFORE baseline (then line 1881). Tool recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | pnpm-lock.yaml:2425 | PRE-EXISTING | raw-body 3.0.2; same advisory/version/score as BEFORE baseline (then line 2391). Tool recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | pnpm-lock.yaml:2769 | PRE-EXISTING | yargs 18.0.0; same advisory/version/score as BEFORE baseline (then line 2730). Tool recommends 18.1.0. |

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree: D:\Arbio-Station\.wt\w1-evidence.
Branch: rb/w1-evidence. HEAD: 33b175594844cc2e5b48ea12cc3792ec9d4da39e.
Diff: f765b94...HEAD.
BEFORE baseline: D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md (revision c3401bffbd1bbcebdc65ecc875844dd181723030).

The requested gate fails because four NEW findings have score >= 70. Triage notes do not suppress or downgrade scanner findings. Scanner warnings alone do not establish exploitable vulnerabilities.

Evidence and coverage:
- git diff --name-only f765b94...HEAD returned 39 files. All still exist, all are text according to git diff --numstat, and none are lockfiles. No paths were excluded.
- aikido_scan_paths was called once with all 39 paths (batch size <= 50), root equal to this absolute worktree, repository_name iambodha/Arbio-Station. Response: scanned_files=39, skipped_paths=[], four findings.
- apps/api/package.json changed, triggering aikido_oss_dependency_scan on root package.json and pnpm-lock.yaml with the same root/repository_name. Response: three findings matching the baseline.
- git diff f765b94...HEAD -- apps/api/package.json shows only an added import:pack script. git diff --quiet f765b94...HEAD -- package.json pnpm-lock.yaml exited 0, confirming both root dependency inputs are unchanged by this diff.
- git diff --unified=0 f765b94...HEAD -- apps/api/src/context/service.ts apps/api/src/data/import/importer.ts apps/api/src/db/evidence-schema.ts reports each as a new file with hunks +1,704; +1,303; +1,1100 respectively. Every flagged source location is therefore added. None of these four findings appears in the BEFORE baseline.
- Dependency scan supplied no line numbers. Table dependency locations are current package declaration locations verified with rg; advisory IDs and versions identify the matches across baseline line shifts.
- Initial and final pre-report git status --porcelain were empty. No repository edits, commits, branch changes, pushes, installs, tests, or remediation performed. This report is the only requested write.
- Both scan calls succeeded without tool errors. Source scan reported no secret or IaC findings; dependency response does not provide scanned-file counts or skipped paths. Scan acceptance does not prove complete parser/rule coverage. No secret values are included.

Exact source scan paths:

```text
apps/api/drizzle.config.ts
apps/api/drizzle/0004_evidence_layer.sql
apps/api/drizzle/0005_evidence_grants_and_vault.sql
apps/api/drizzle/meta/0004_snapshot.json
apps/api/drizzle/meta/0005_snapshot.json
apps/api/drizzle/meta/_journal.json
apps/api/package.json
apps/api/src/context/audience.ts
apps/api/src/context/errors.ts
apps/api/src/context/hierarchy.ts
apps/api/src/context/index.ts
apps/api/src/context/service.ts
apps/api/src/context/sql-data-source.ts
apps/api/src/context/text-query.ts
apps/api/src/data/import/cli.ts
apps/api/src/data/import/evidence-builder.ts
apps/api/src/data/import/ids.ts
apps/api/src/data/import/importer.ts
apps/api/src/data/import/index.ts
apps/api/src/data/import/pack-index.ts
apps/api/src/data/import/pack-types.ts
apps/api/src/data/import/scrub.ts
apps/api/src/data/import/secrets.ts
apps/api/src/data/import/time.ts
apps/api/src/data/import/transform.ts
apps/api/src/data/import/write.ts
apps/api/src/db/access-secrets.ts
apps/api/src/db/client.ts
apps/api/src/db/evidence-schema.ts
apps/api/src/history/index.ts
apps/api/src/history/service.ts
apps/api/test/evidence/context.test.ts
apps/api/test/evidence/fixture.ts
apps/api/test/evidence/history.test.ts
apps/api/test/evidence/import.test.ts
apps/api/test/evidence/scrub.test.ts
apps/api/test/evidence/sql-data-source.test.ts
docs/api/openapi.yaml
packages/contracts/src/entities/evidence.ts
```

