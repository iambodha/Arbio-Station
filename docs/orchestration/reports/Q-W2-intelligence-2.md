GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---:|---|---|---|---|
| 13 | generic-api-key-sensitive | apps/api/test/agent/review.test.ts:229 | NEW | Generic API key heuristic in an added test file. Diff confirms line 229 is added; no matching baseline finding. Value and snippet omitted. |
| 36 | AIKIDO-2026-875097 | pnpm-lock.yaml:1921 | PRE-EXISTING | es-module-lexer 2.3.2; same advisory/version as baseline (formerly line 1881). Package entry is unchanged. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | pnpm-lock.yaml:2458 | PRE-EXISTING | raw-body 3.0.2; same advisory/version as baseline (formerly line 2391). Package entry is unchanged. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | pnpm-lock.yaml:2802 | PRE-EXISTING | yargs 18.0.0; same advisory/version as baseline (formerly line 2730). Package entry is unchanged. Scanner recommends 18.1.0. |

Date: 2026-11-29. Repository: iambodha/Arbio-Station.
Worktree: D:\Arbio-Station\.wt\w2-intelligence.
Branch: rb/w2-intelligence.
HEAD: 903c57ffc0caedbdf459ce1047be7dcb2dd53857.
Comparison: git diff f765b94...HEAD.
Baseline: D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md.

Result: 1 NEW finding (score 13), 3 PRE-EXISTING findings (scores 36, 37, 24); zero NEW findings with score >= 70.

Coverage and tool evidence:
- git diff --name-only f765b94...HEAD returned 45 changed paths.
- Existence checks and git diff --numstat confirmed 44 eligible existing nonbinary files. No deleted or binary files; pnpm-lock.yaml excluded only from source scanning.
- aikido_scan_paths called once with all 44 paths below (batch size <= 50), root set to this absolute worktree path, repository_name iambodha/Arbio-Station.
- Source scan returned scanned_files: 44, skipped_paths: [], and the single score-13 finding above.
- apps/api/package.json and pnpm-lock.yaml changed, so aikido_oss_dependency_scan also ran on root package.json + pnpm-lock.yaml with the same root and repository_name. Returned exactly the three advisories above.
- Dependency tool supplied no line numbers; table locations identify current package declaration lines using rg -n. Matching snapshot entries also occur at lines 3961, 4517, and 4854 respectively.
- git diff --unified=0 f765b94...HEAD -- apps/api/test/agent/review.test.ts shows new file mode 100644 and hunk @@ -0,0 +1,807 @@, establishing flagged line 229 as added.
- git diff --unified=0 f765b94...HEAD -- pnpm-lock.yaml apps/api/package.json confirms only Google GenAI/OpenAI importer additions and OpenAI package/snapshot additions; the flagged dependency declarations are not added lines.
- Baseline contains the same three dependency advisory IDs, versions and scores. Its other findings are outside this changed-file scan scope; this gate does not claim they were remediated.
- Temporary Aikido scan-directory prefix removed from the test finding path. No secret values or snippets included.

Read-only assessment: no source edits, commits, branch changes, installs, tests or pushes. Initial and final worktree git status --porcelain are empty. Only this requested report was written outside the worktree.
Limit: tool acceptance and aggregate scanned counts do not establish complete parser/rule coverage or exploitability; this is a diff security gate, not a whole-repository clean bill of health.

Exact source scan paths:
```text
apps/api/package.json
apps/api/src/agent/abort.ts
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
apps/api/src/logging/redact.ts
apps/api/test/agent/__snapshots__/scenarios.test.ts.snap
apps/api/test/agent/assembler.test.ts
apps/api/test/agent/copilot.test.ts
apps/api/test/agent/fixtures.ts
apps/api/test/agent/interpret.test.ts
apps/api/test/agent/planner.test.ts
apps/api/test/agent/plans.ts
apps/api/test/agent/review.test.ts
apps/api/test/agent/runs.test.ts
apps/api/test/agent/scenarios.test.ts
apps/api/test/llm/gateway.test.ts
```

