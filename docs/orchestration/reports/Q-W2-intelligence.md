GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---|---|---|---|---|
| 36 | AIKIDO-2026-875097 | pnpm-lock.yaml:1921 | PRE-EXISTING | es-module-lexer 2.3.2; same advisory/version as BEFORE baseline (line 1881). Package entry exists at f765b94 and is not added by this diff. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | pnpm-lock.yaml:2458 | PRE-EXISTING | raw-body 3.0.2; same advisory/version as BEFORE baseline (line 2391). Package entry exists at f765b94 and is not added by this diff. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | pnpm-lock.yaml:2802 | PRE-EXISTING | yargs 18.0.0; same advisory/version as BEFORE baseline (line 2730). Package entry exists at f765b94 and is not added by this diff. Scanner recommends 18.1.0. |

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree: D:\Arbio-Station\.wt\w2-intelligence. Branch: rb/w2-intelligence.
HEAD: 44210e88ab9be763f2e9d36896010549e363e0c2.
Diff: f765b94...HEAD.
BEFORE baseline: D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md.

Result: 0 NEW findings; 3 PRE-EXISTING dependency findings. No NEW finding has score >= 70. SAST/Secrets/IaC returned no findings.

Coverage and command evidence:
- git diff --name-only f765b94...HEAD returned 42 paths. All still exist; git diff --numstat reported no binary files. Excluded only pnpm-lock.yaml from source scanning; included the text test snapshot.
- aikido_scan_paths: one batch of 41 files, root set to this absolute worktree and repository_name iambodha/Arbio-Station. Exact response: {"issues":[],"scanned_files":41,"skipped_paths":[]}.
- apps/api/package.json and pnpm-lock.yaml changed, so aikido_oss_dependency_scan scanned root package.json plus pnpm-lock.yaml with the same root/repository. Returned exactly the three findings in the table; neither scan returned an error.
- git diff --unified=0 f765b94...HEAD -- pnpm-lock.yaml apps/api/package.json: adds @google/genai 3.6.1 and openai 7.61.0 importer entries; adds openai package/snapshot entries. None of the three flagged package declarations or snapshots is an added line.
- git show f765b94:pnpm-lock.yaml confirms all three flagged package versions and snapshots already existed. Current package declaration lines were located using rg; dependency scan itself supplies a file but no line, so table lines are locally determined.
- Initial and final git status --porcelain were empty. No source edits, installs, tests, commits, branch changes or pushes. Only this requested report was written.

Scope: changed-file source scan plus root dependency scan; unchanged source findings from the BEFORE baseline are outside this diff gate. Tool acceptance and no findings do not establish complete security coverage. No secret values or snippets are reproduced.

Exact source scan paths (41):
```text
apps/api/package.json
apps/api/src/agent/assembler.ts
apps/api/src/agent/budget.ts
apps/api/src/agent/copilot.ts
apps/api/src/agent/errors.ts
apps/api/src/agent/exec.ts
apps/api/src/agent/fakes.ts
apps/api/src/agent/ids.ts
apps/api/src/agent/index.ts
apps/api/src/agent/interpret.ts
apps/api/src/agent/interpretation.ts
apps/api/src/agent/plan-guard.ts
apps/api/src/agent/planner.ts
apps/api/src/agent/ports.ts
apps/api/src/agent/prompts.ts
apps/api/src/agent/rules-planner.ts
apps/api/src/agent/run-store.ts
apps/api/src/agent/runs.ts
apps/api/src/agent/sanitize.ts
apps/api/src/agent/service.ts
apps/api/src/agent/snapshot.ts
apps/api/src/llm/config.ts
apps/api/src/llm/errors.ts
apps/api/src/llm/fake.ts
apps/api/src/llm/gateway.ts
apps/api/src/llm/gemini.ts
apps/api/src/llm/index.ts
apps/api/src/llm/openai.ts
apps/api/src/llm/policy.ts
apps/api/src/llm/structured.ts
apps/api/src/llm/types.ts
apps/api/test/agent/__snapshots__/scenarios.test.ts.snap
apps/api/test/agent/assembler.test.ts
apps/api/test/agent/copilot.test.ts
apps/api/test/agent/fixtures.ts
apps/api/test/agent/interpret.test.ts
apps/api/test/agent/planner.test.ts
apps/api/test/agent/plans.ts
apps/api/test/agent/runs.test.ts
apps/api/test/agent/scenarios.test.ts
apps/api/test/llm/gateway.test.ts
```

