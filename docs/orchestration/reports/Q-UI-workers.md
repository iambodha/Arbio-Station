GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---|---|---|---|---|
| 1 | AIK_html_insecure-document-method | docs/superpowers/mockups/staff-workspace.html:343 | NEW | Renders hardcoded view labels/counts. |
| 1 | AIK_html_insecure-document-method | docs/superpowers/mockups/staff-workspace.html:366 | NEW | Renders rows from local mock arrays (366-371). |
| 1 | AIK_html_insecure-document-method | docs/superpowers/mockups/staff-workspace.html:384 | NEW | Renders hardcoded evidence (384-386). |
| 1 | AIK_html_insecure-document-method | docs/superpowers/mockups/staff-workspace.html:389 | NEW | Renders metadata selected from local evidence array. |
| 1 | AIK_html_insecure-document-method | docs/superpowers/mockups/staff-workspace.html:405 | NEW | Renders hardcoded timeline array. |
| 1 | AIK_html_insecure-document-method | docs/superpowers/mockups/staff-workspace.html:411 | NEW | Selects literal approval/takeover/rejection markup (411-413). |
| 1 | AIK_html_insecure-document-method | docs/superpowers/mockups/staff-workspace.html:430 | NEW | Uses canned response lookup or literal fallback; question displayed through textContent at line 427. |

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree: D:\Arbio-Station\.wt\ui-workers.
HEAD: 422dae9e4ae5233ed290b5f6f0a437c0091325cb.
Comparison: c3401bf...HEAD (baseline revision c3401bffbd1bbcebdc65ecc875844dd181723030).

Gate criterion: fail only for NEW findings with numeric score >= 70. Seven NEW findings, all score 1; zero NEW findings >= 70. No PRE-EXISTING findings returned in this changed-file scan. These scanner warnings do not establish exploitable XSS; inspected sinks are in a standalone documentation mockup. No remediation performed.

Baseline comparison: read D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md. Its 34 findings (31 source/secrets and 3 dependencies) do not include these locations or this HTML rule. Classification is established by `git diff c3401bf...HEAD -- docs/superpowers/mockups/staff-workspace.html`: `new file mode 100644`, hunk `@@ -0,0 +1,450 @@`. Every flagged line is added. Baseline findings outside this diff were not rescanned and are not claimed resolved.

Coverage and evidence:
- `git diff --name-only c3401bf...HEAD`: 42 changed paths.
- Existing eligible text files: 39. Deleted: apps/web/src/staff/Buildings.tsx, apps/web/src/staff/Inbox.tsx, apps/web/src/staff/TicketTree.tsx. No changed binaries or lockfiles.
- `aikido_scan_paths`: one batch of 39 files, root D:\Arbio-Station\.wt\ui-workers, repository_name iambodha/Arbio-Station. Response: scanned_files=39, skipped_paths=[], issues=7. No scan errors.
- No package.json or pnpm-lock.yaml changed anywhere in the diff; conditional aikido_oss_dependency_scan was not required and was not run.
- Initial git status --porcelain was empty. No source edits, commits, branch changes, pushes, tests, builds, or installs. This report is the only written artifact.
- Scan acceptance/counts do not establish complete parser/rule coverage for every file type. No dynamic exploit verification was performed.

Exact submitted paths (existing changed text files):

```text
apps/web/README.md
apps/web/src/App.tsx
apps/web/src/staff/StaffApp.tsx
apps/web/src/staff/api.test.ts
apps/web/src/staff/api.ts
apps/web/src/staff/case-workspace/CaseWorkspace.test.tsx
apps/web/src/staff/case-workspace/CaseWorkspace.tsx
apps/web/src/staff/case-workspace/WorkspaceHeader.tsx
apps/web/src/staff/case-workspace/copilot/CopilotPanel.test.tsx
apps/web/src/staff/case-workspace/copilot/CopilotPanel.tsx
apps/web/src/staff/case-workspace/copilot/CorrectStation.tsx
apps/web/src/staff/case-workspace/evidence/EvidencePanel.test.tsx
apps/web/src/staff/case-workspace/evidence/EvidencePanel.tsx
apps/web/src/staff/case-workspace/evidence/SourceViewer.tsx
apps/web/src/staff/case-workspace/evidence/citations.test.ts
apps/web/src/staff/case-workspace/evidence/citations.tsx
apps/web/src/staff/case-workspace/focus.ts
apps/web/src/staff/case-workspace/timeline/ApprovalCard.tsx
apps/web/src/staff/case-workspace/timeline/CaseBrief.tsx
apps/web/src/staff/case-workspace/timeline/Plan.tsx
apps/web/src/staff/case-workspace/timeline/Timeline.test.tsx
apps/web/src/staff/case-workspace/timeline/Timeline.tsx
apps/web/src/staff/case-workspace/useWorkspace.ts
apps/web/src/staff/client.ts
apps/web/src/staff/mock/client.test.ts
apps/web/src/staff/mock/client.ts
apps/web/src/staff/mock/fixtures.ts
apps/web/src/staff/operations/OperationsSheet.test.tsx
apps/web/src/staff/operations/OperationsSheet.tsx
apps/web/src/staff/operations/SheetToolbar.tsx
apps/web/src/staff/operations/query.test.ts
apps/web/src/staff/operations/query.ts
apps/web/src/staff/operations/useSheetQuery.ts
apps/web/src/staff/types.ts
apps/web/src/staff/ui/chips.test.ts
apps/web/src/staff/ui/chips.tsx
docs/superpowers/mockups/staff-workspace.html
docs/superpowers/plans/2026-11-28-staff-workspace.md
docs/superpowers/specs/2026-11-28-staff-workspace-design.md
```

