GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---|---|---|---|---|
| — | — | — | — | No findings returned for the 35 changed files. |

Date: 2026-11-29.
Repository: iambodha/Arbio-Station.
Worktree: D:\Arbio-Station\.wt\w5-wire.
Branch: rb/w5-wire.
HEAD and diff base: a53ee0b39feaa5a07834b6b21cea1d1e64eaaca3 (`a53ee0b`).
Scope: staged and unstaged tracked changes against the base, plus untracked files.

## Evidence

- `git diff --name-only a53ee0b`: 25 tracked changed files.
- `git status --short` showed the tracked changes plus untracked `apps/web/src/staff/api/` and `apps/web/src/staff/mock/types.ts`. Expanded untracked entries with `git ls-files --others --exclude-standard`: 10 files.
- Unique existing text files selected: 35. No deleted files, binary files or lockfiles were present in this selection.
- `aikido_scan_paths` called once with all 35 files (batch size <= 50), root `D:\Arbio-Station\.wt\w5-wire`, repository_name `iambodha/Arbio-Station`.
- Exact scan payload returned: `{"issues":[],"scanned_files":35,"skipped_paths":[]}`; tool `isError: false`.
- No `package.json` or `pnpm-lock.yaml` changed, including untracked files. Conditional `aikido_oss_dependency_scan` was therefore not required and was not run.
- Compared with BEFORE baseline `D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md` (revision c3401bffbd1bbcebdc65ecc875844dd181723030; 31 source/secrets findings and 3 dependency findings). No current findings require NEW/PRE-EXISTING classification or flagged-line diff inspection. Untracked files would be entirely NEW if flagged.
- NEW findings with score >= 70: 0. Gate passes under the requested rule.
- Worktree files were not edited; no commit, branch change or push. Only this requested report was written.

## Submitted files

```text
apps/web/src/staff/api/client.test.ts
apps/web/src/staff/api/client.ts
apps/web/src/staff/api/fixtures.test-support.ts
apps/web/src/staff/api/http.ts
apps/web/src/staff/api/map.test.ts
apps/web/src/staff/api/map.ts
apps/web/src/staff/api/query.ts
apps/web/src/staff/api/sse.test.ts
apps/web/src/staff/api/sse.ts
apps/web/src/staff/case-workspace/CaseWorkspace.tsx
apps/web/src/staff/case-workspace/copilot/CopilotPanel.test.tsx
apps/web/src/staff/case-workspace/copilot/CopilotPanel.tsx
apps/web/src/staff/case-workspace/copilot/CorrectStation.tsx
apps/web/src/staff/case-workspace/evidence/citations.tsx
apps/web/src/staff/case-workspace/evidence/EvidencePanel.tsx
apps/web/src/staff/case-workspace/evidence/SourceViewer.tsx
apps/web/src/staff/case-workspace/timeline/ApprovalCard.tsx
apps/web/src/staff/case-workspace/timeline/CaseBrief.tsx
apps/web/src/staff/case-workspace/timeline/Timeline.test.tsx
apps/web/src/staff/case-workspace/useWorkspace.ts
apps/web/src/staff/case-workspace/WorkspaceHeader.tsx
apps/web/src/staff/client.ts
apps/web/src/staff/mock/client.ts
apps/web/src/staff/mock/fixtures.ts
apps/web/src/staff/mock/types.ts
apps/web/src/staff/operations/OperationsSheet.tsx
apps/web/src/staff/operations/query.ts
apps/web/src/staff/operations/SheetToolbar.tsx
apps/web/src/staff/StaffApp.tsx
apps/web/src/staff/types.ts
apps/web/src/staff/ui/chips.tsx
docs/api/openapi.yaml
packages/contracts/src/api/operations.ts
packages/contracts/src/api/pages.ts
packages/contracts/src/projections/staff.ts
```

## Limits

This is a changed-file local SAST/Secrets/IaC gate, not a full-repository or dependency reassessment. Existing baseline findings outside this diff are not cleared by this result. Aggregate scanned-file counts and empty skipped_paths confirm acceptance, not per-file parser/rule coverage. No tests or builds were run for this read-only assessment.

