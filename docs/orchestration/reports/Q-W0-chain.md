GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---:|---|---|---|---|
| 75 | AIK_js_prototype_pollution_recursive_func_call | `apps/voice/apps/mcp-server/src/tools.ts:242` | PRE-EXISTING | Baseline same rule/location. Flagged assignment unchanged; diff only changes contract import at line 15. |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/config.ts:98` | PRE-EXISTING | Baseline same rule/location. Flagged open unchanged; diff only changes type import at line 3. |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/recorder.test.ts:25` | PRE-EXISTING | Baseline same rule/location. Test file read unchanged; diff only changes type import at line 5. |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/recorder.ts:53` | PRE-EXISTING | Baseline same rule/location. Flagged operations unchanged; diff only changes type import at line 3. |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/recorder.ts:320` | PRE-EXISTING | Baseline same rule/location. Flagged operations unchanged; diff only changes type import at line 3. |
| 70 | AIK_ts_node_timing_attack | `apps/voice/packages/context/src/repository.ts:347` | PRE-EXISTING | Baseline same rule/location; baseline triage identifies search scoring comparison, not password comparison. Lines 347-348 unchanged; diff only changes type import at line 5. |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/packages/v2t-tickets/src/store.ts:151` | PRE-EXISTING | Baseline same rule/location. Flagged persistence operation unchanged; diff only changes contract import at line 20. |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/packages/v2t-tickets/src/store.ts:342` | PRE-EXISTING | Baseline same rule/location. Flagged persistence operation unchanged; diff only changes contract import at line 20. |
| 70 | AIK_ts_generic_path_traversal | `apps/web/vite.config.ts:46` | PRE-EXISTING | Baseline same rule/write operation reported at line 45 (current scanner: 46). Current flagged line unchanged; diff only changes aliases at lines 61-62. |
| 36 | AIKIDO-2026-875097 | `pnpm-lock.yaml:1915` | PRE-EXISTING | es-module-lexer 2.3.2; same advisory/version in BEFORE baseline and main. Package entry not added by diff. Scanner supplies no line; line located locally. |
| 37 | AIKIDO-2026-274460 | `pnpm-lock.yaml:2425` | PRE-EXISTING | raw-body 3.0.2; same advisory/version in BEFORE baseline and main. Package entry not added by diff. Scanner supplies no line; line located locally. |
| 24 | AIKIDO-2026-922647 | `pnpm-lock.yaml:2769` | PRE-EXISTING | yargs 18.0.0; same advisory/version in BEFORE baseline and main. Package entry not added by diff. Scanner supplies no line; line located locally. |

## Scope and result

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree: `D:\Arbio-Station\.wt\w0b-contracts`.
Branch: `rb/w0b-contracts`.
HEAD: `a149e49680cc08dc987528953f7c664bbed4f33b`.
Local main: `1af3dfa846764690c86696f58a0cb505f285a3fd`.
Merge base used by `main...HEAD`: `700049fd1dea4acf8b90b6ae3f580fff72af9d43`.
BEFORE baseline: `D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md`, revision `c3401bffbd1bbcebdc65ecc875844dd181723030`.

No NEW findings at any score. Nine source findings and three dependency findings are PRE-EXISTING. Eight returned source findings score at least 70; none is on an added line. PASS follows the requested rule: no NEW finding with score >= 70. This is a branch-diff finding gate, not a claim that the repository is vulnerability-free or that every scan engine completed.

## Scan evidence and coverage limitation

`git diff --name-only main...HEAD` returned 202 paths. All still exist and none was binary according to `git diff --numstat main...HEAD`. Excluded only `pnpm-lock.yaml` from source scanning; it was scanned separately for dependencies. Markdown, generated OpenAPI YAML, and .gitignore were included because the brief excludes only deleted/binary/lockfiles.

Called `aikido_scan_paths` with the absolute worktree root and repository_name `iambodha/Arbio-Station` in five batches (50, 50, 50, 50, 1). Returned scanned_files counts were 50, 50, 50, 50, 1; every skipped_paths array was empty.

| Batch | Submitted / reported scanned | Findings | Result |
|---|---:|---:|---|
| 1 | 50 / 50 | 5 | SAST findings returned; isError=true because IaC failed |
| 2 | 50 / 50 | 1 | isError=false |
| 3 | 50 / 50 | 3 | isError=false |
| 4 | 50 / 50 | 0 | isError=false |
| 5 | 1 / 1 | 0 | isError=false |

Batch 1 included Dockerfile. Aikido reported Checkov exit code 1: Windows relpath raised `ValueError: path is on mount 'D:', start on mount 'C:'`, followed by `NameError: name 'exit' is not defined`. Its response explicitly states: "No IaC results are included in this scan." Dockerfile IaC coverage is therefore incomplete. Do not interpret the PASS as successful IaC validation. No source or environment changes were made to work around this tool failure.

Because apps/api/package.json, packages/contracts/package.json, and pnpm-lock.yaml changed, called `aikido_oss_dependency_scan` on root `package.json` and `pnpm-lock.yaml`, with the same root/repository name. It returned isError=false and the three advisories above.

## Classification evidence

Inspected `git diff --unified=0 main...HEAD -- <file>` for every flagged source file and the lockfile. All flagged source lines are outside added hunks. The voice files only change contract imports at lines 15, 3, 5, 3, 5, and 20 respectively; apps/web/vite.config.ts changes aliases at lines 61-62. Findings match the BEFORE baseline by rule, file and operation (the Vite scanner line differs by one).

For dependencies, located the current package declaration lines using `rg -n` and confirmed all three exact versions in `git show main:pnpm-lock.yaml`; none of those package declarations is added in the branch diff. All three advisory IDs and versions match the BEFORE report. Scanner dependency responses provide no source line or rule_id field; advisory IDs were extracted from issue_description and lines located locally.

Baseline findings in files outside this branch diff were not rescanned and are not represented as resolved. Tool acceptance/file counts do not establish per-file parser coverage or exploitability. No build/tests were needed for this read-only scan.

Initial and final `git status --porcelain` were empty. No edits, commits, branch changes, installs, or pushes were made in the worktree. The only written artifact is this requested report. No secret values are included.

## Exact source scan paths

Paths below are in submission order; every consecutive group of 50 is one batch.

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
apps/api/test/auth.test.ts
apps/api/test/v1-routes.test.ts
apps/voice/apps/mcp-server/src/live-handlers.ts
apps/voice/apps/mcp-server/src/mcp-live.test.ts
apps/voice/apps/mcp-server/src/mcp.test.ts
apps/voice/apps/mcp-server/src/tools.ts
apps/voice/apps/mcp-server/src/types.ts
apps/voice/apps/server/src/app.test.ts
apps/voice/apps/server/src/app.ts
apps/voice/apps/server/src/arbio/arbio.test.ts
apps/voice/apps/server/src/arbio/bridge.ts
apps/voice/apps/server/src/config.ts
apps/voice/apps/server/src/recorder.test.ts
apps/voice/apps/server/src/recorder.ts
apps/voice/apps/server/src/socket.ts
apps/voice/apps/server/src/v2t.ts
apps/voice/apps/server/src/wiring.ts
apps/voice/apps/web/src/App.tsx
apps/voice/apps/web/src/components/CaptionList.tsx
apps/voice/apps/web/src/components/CaseReviewCard.tsx
apps/voice/apps/web/src/components/DocumentsPanel.tsx
apps/voice/apps/web/src/components/GuestDevicePreview.tsx
apps/voice/apps/web/src/components/GuidancePanel.tsx
apps/voice/apps/web/src/components/InviteLinks.tsx
apps/voice/apps/web/src/components/LanguagePair.tsx
apps/voice/apps/web/src/components/ModeControl.tsx
apps/voice/apps/web/src/components/NewSessionControl.tsx
apps/voice/apps/web/src/components/OperatorDiagnostics.tsx
apps/voice/apps/web/src/components/OperatorView.tsx
apps/voice/apps/web/src/components/SessionCreationForm.tsx
apps/voice/apps/web/src/components/SourceCards.tsx
apps/voice/apps/web/src/components/TicketsPanel.tsx
apps/voice/apps/web/src/components/WorkflowTraceCanvas.tsx
apps/voice/apps/web/src/components/captionList.test.ts
apps/voice/apps/web/src/components/operatorDiagnostics.test.ts
apps/voice/apps/web/src/components/ticketsUi.test.ts
apps/voice/apps/web/src/lib/api.ts
apps/voice/apps/web/src/lib/auth.ts
apps/voice/apps/web/src/lib/errorPresentation.ts
apps/voice/apps/web/src/lib/playbackTransportLoss.test.ts
apps/voice/apps/web/src/lib/playbackTransportLoss.ts
apps/voice/apps/web/src/lib/postStopSuppression.test.ts
apps/voice/apps/web/src/lib/postStopSuppression.ts
apps/voice/apps/web/src/lib/protocol.ts
apps/voice/apps/web/src/lib/routing.test.ts
apps/voice/apps/web/src/lib/routing.ts
apps/voice/apps/web/src/lib/sessionReducer.test.ts
apps/voice/apps/web/src/lib/sessionReducer.ts
apps/voice/apps/web/src/lib/useSessionController.ts
apps/voice/apps/web/src/lib/wsClient.ts
apps/voice/apps/web/src/media/playback.test.ts
apps/voice/apps/web/src/media/playback.ts
apps/voice/apps/web/src/media/playbackController.test.ts
apps/voice/apps/web/src/media/vonageOriginals.ts
apps/voice/apps/web/vite.config.ts
apps/voice/packages/arbio-ops/src/arbio-ops.test.ts
apps/voice/packages/arbio-ops/src/conflicts.ts
apps/voice/packages/arbio-ops/src/occupancy.ts
apps/voice/packages/arbio-ops/src/proactive.ts
apps/voice/packages/arbio-ops/src/roster.ts
apps/voice/packages/arbio-ops/src/store.ts
apps/voice/packages/arbio-ops/src/types.ts
apps/voice/packages/context/src/adapters/tavily.ts
apps/voice/packages/context/src/lindenhof-fixtures.test.ts
apps/voice/packages/context/src/local-guidance.test.ts
apps/voice/packages/context/src/local-guidance.ts
apps/voice/packages/context/src/model.ts
apps/voice/packages/context/src/repository.test.ts
apps/voice/packages/context/src/repository.ts
apps/voice/packages/core/src/capabilities.ts
apps/voice/packages/core/src/controller.ts
apps/voice/packages/core/src/export.ts
apps/voice/packages/core/src/guidance.ts
apps/voice/packages/core/src/ports.ts
apps/voice/packages/core/src/records.ts
apps/voice/packages/core/src/runtime.test.ts
apps/voice/packages/core/src/runtime.ts
apps/voice/packages/core/src/store.ts
apps/voice/packages/core/src/testing/fakes.ts
apps/voice/packages/core/src/views.ts
apps/voice/packages/core/src/voice-context.test.ts
apps/voice/packages/providers/src/__tests__/gradium-transport.test.ts
apps/voice/packages/providers/src/__tests__/providers.test.ts
apps/voice/packages/providers/src/__tests__/voice-context.test.ts
apps/voice/packages/providers/src/audio.ts
apps/voice/packages/providers/src/health.ts
apps/voice/packages/providers/src/sanitize.ts
apps/voice/packages/providers/src/supervisor.ts
apps/voice/packages/providers/src/transcription.ts
apps/voice/packages/providers/src/translation.ts
apps/voice/packages/providers/src/voice.ts
apps/voice/packages/providers/src/vonage.ts
apps/voice/packages/triage/src/extractor.ts
apps/voice/packages/triage/src/pipeline.ts
apps/voice/packages/triage/src/policy.ts
apps/voice/packages/triage/src/system-one.ts
apps/voice/packages/triage/src/triage.test.ts
apps/voice/packages/triage/src/triage.ts
apps/voice/packages/triage/src/types.ts
apps/voice/packages/v2t-tickets/src/correlator.ts
apps/voice/packages/v2t-tickets/src/kb-loop.ts
apps/voice/packages/v2t-tickets/src/replay.ts
apps/voice/packages/v2t-tickets/src/service.ts
apps/voice/packages/v2t-tickets/src/store.ts
apps/voice/packages/v2t-tickets/src/tickets.test.ts
apps/voice/packages/v2t-tickets/src/types.ts
apps/voice/tests/integration/concierge-robot.test.ts
apps/voice/tests/integration/voice-context-tool.test.ts
apps/voice/tests/integration/voice-lifecycle.test.ts
apps/voice/tests/integration/voice-provider-boundaries.test.ts
apps/voice/tests/integration/voice-to-ticket.test.ts
apps/voice/tsconfig.json
apps/voice/vitest.config.ts
apps/web/src/clients/mock/markdownHook.ts
apps/web/src/clients/mock/seeds.ts
apps/web/src/clients/mock/tickets.test.ts
apps/web/src/clients/mock/tickets.ts
apps/web/src/clients/types.ts
apps/web/src/clients/voice.ts
apps/web/src/domain/caseMarkdown.ts
apps/web/src/domain/stage.test.ts
apps/web/src/domain/stage.ts
apps/web/src/screens/Emergency.tsx
apps/web/src/screens/ReportProblem.tsx
apps/web/src/screens/issues/selfFix.ts
apps/web/tsconfig.json
apps/web/vite.config.ts
apps/web/vitest.config.ts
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
packages/contracts/src/escalation.ts
packages/contracts/src/event-envelope.ts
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
packages/contracts/test/envelopes.test.ts
packages/contracts/test/events-tools.test.ts
packages/contracts/test/openapi.test.ts
packages/contracts/test/shapes.test.ts
packages/contracts/test/state-machines.test.ts
packages/contracts/test/stream-types.test.ts
packages/contracts/tsconfig.browser.json
packages/contracts/tsconfig.build.json
packages/contracts/tsconfig.json
packages/contracts/vitest.config.ts
```

