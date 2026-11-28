# H1 — Staff workspace human-developer handoff

Date: 2026-11-28. Agent: Codex H1. Worktree: `D:\Arbio-Station\.wt\handoff-staff-ui`. Branch remains `rb/handoff-staff-ui`; original HEAD `c3401bf`.

## Outcome

Created all requested handoff artifacts and an isolated, compiling scaffold. Existing staff code, router, guest app, packages/contracts, docs/api, docs/adr and apps/api were not changed. No push or branch change. **No commits were created: Windows ACLs prevent Git from creating the worktree index.lock.** All 17 new repository files remain untracked and intact for manager staging/integration.

## Files created

Documentation:

- `docs/handoff/staff-workspace/README.md`: 13 requested sections; product framing/metrics, four-layer ASCII diagram, glossary and state semantics, operations-sheet spec, three-panel and tablet/mobile wireframes, complete draft TypeScript view models, W0-reconciled endpoint table, interaction rules, old UI inventory/reuse/defects, Ark/accessibility guidance, accurate local-run/mock instructions, ownership/PR agreement, S-001–S-017 testable criteria, open questions.
- `docs/handoff/staff-workspace/API_REQUESTS.md`: empty endpoint | why | requested by | status template; no invented requests.
- `docs/handoff/staff-workspace/AGENT_CONTEXT.md`: compact prompt-ready context, 640 words (approximately two pages), covering ownership/rules/architecture/contracts/conventions/do/don't/run and verification.

Under `apps/web/src/staff/workspace-next/`:

- `types.ts`: DRAFT presentation models for OperationsRow, CaseWorkspace, TimelineEvent, EvidenceSource/Item, ApprovalCard, ActionView, AgentRunView, CopilotMessage, SavedView, Page<T>, RFC 9457 Problem, domain ProblemInstance, turns, query, commands, feedback, mutation context and stream facade. Header points to future @arbio-station/contracts authority.
- `fixtures/index.ts`: 40 unique operations rows covering all S01–S14 titles/situations; explicit simulation variants; three full cases: `case-s02-1` lock battery/access risk, `case-s01-1` heating, `case-s06-1` cleaning/turnover conflict. Seven evidence kinds per full case and 21 source originals; timeline/action references; pending approval, uncertain receipt, current plan/run and cited copilot transcript. Guest labels only, no credentials/codes/contact PII; no private dataset JSON imports. All historical records/policies/outcomes are hand-authored illustrative simulation, not asserted imported records.
- `api.ts`: WorkspaceClient interface, createMockWorkspaceClient, WorkspaceApiError. Read/filter/sort/cursor, exact-ID workspace/source/evidence/copilot reads, in-memory saved views with idempotent replay, explicit mock identity and case/resource-scoped event/status injection with unsubscribe.
- `api.test.ts`: five meaningful checks: scenario/reference/source integrity and exact-ID misses; complete nonduplicating pagination/filtering; mutation rejection and clone isolation; stream scoping/unsubscribe; saved-view idempotency/key-conflict handling.
- `OperationsSheet.tsx`
- `SheetFilters.tsx`
- `SavedViews.tsx`
- `CaseWorkspace.tsx`
- `evidence/EvidencePanel.tsx`
- `evidence/SourceViewer.tsx`
- `timeline/CaseBrief.tsx`
- `timeline/Timeline.tsx`
- `timeline/ApprovalCard.tsx`
- `copilot/CopilotPanel.tsx`

Each component has exported typed props, a TODO checklist and a minimal labelled placeholder. No router wiring, imports into production entry, dependency changes or existing-code edits.

## What works / honest scaffold limits

- UI development can begin against explicit mock reads, source drilldown, query/view management, pending/error/freshness states, fixture transcripts and typed props.
- Mock operational mutations (approve/modify/reject/takeover/case command/copilot send/feedback) deliberately reject `501 not_implemented`. They do not invent authorization, execution, message delivery or resolution. This is a read-oriented starter facade, not a backend simulator or central agent implementation.
- Only three exact case IDs have full workspace fixtures. Other operations rows return 404 on open, never an unrelated case.
- Mock stream is scoped in-process notification injection; no real SSE, replay persistence or token deltas. `emit` does not persist data. Saved views reset per client instance. Created-sort fixtures share a creation batch. Real cursors must be opaque.
- No finished screens, keyboard/virtualization/accessibility/performance/browser integration claims. S-001–S-017 are explicit future acceptance gates; 1,000-row benchmark remains future work.

## W0 provenance: taken vocabulary versus DRAFT shapes

Read W0's `packages/contracts/src/**` in the authorized sibling worktree. OpenAPI initially did not exist, then appeared during this task; final endpoint map was reconciled to `docs/api/openapi.yaml` and `src/api/operations.ts`/`bodies.ts`/`streams.ts` before delivery. W0 is still in progress; this is an inspected draft, not a runtime verification or final integration snapshot.

Taken from W0: case-state/AI-state/channel/escalation vocabulary; operations row field vocabulary; evidence rank/relevance/source fields; approval concepts; RFC 9457 error names; default/max cursor page sizes; actual endpoint paths, If-Match and idempotency semantics. Canonical schemas inspected include `projections/staff.ts` OperationsRowSchema/CaseWorkspaceSchema/EvidenceItemSchema/TimelineItemSchema/ApprovalCardSchema/ActionViewSchema/AgentRunViewSchema/EvidenceSourceSchema; entity conversation/evidence/action/agent types; pagination and problem-details; api SavedView/copilot/feedback bodies.

All starter types remain explicitly DRAFT view models. They intentionally do not import W0: today's web alias for @arbio-station/contracts resolves to voice's old package. Workspace/approval/source/run shapes are flattened; source viewer only models text; readable mock IDs are not W0 minted IDs; action state display currently shows six headline phases and needs canonical awaiting_approval/rejected/cancelled mapping too. Canonical copilot history is ConversationTurn; canonical saved views have shared/builtIn/createdBy/createdAt rather than local scope/ownerId.

Correct endpoint paths now documented:

- GET `/v1/cases/:caseId` returns workspace, not invented `/workspace` suffix.
- Approval commands live under `/v1/approvals/:approvalId/*`; case-level takeover maps to `/v1/cases/:caseId/agent-mode`.
- Case claim/release/handover/escalate/confirm-fix/notes each have their own route (starter caseCommand is a facade dispatcher).
- Saved views use `/v1/case-views` create/list/delete, not `/saved-views`; update is not in inspected contract.
- Feedback is POST `/v1/feedback`; copilot messages/events are case-scoped.
- Existing auth is unversioned today; README lists it separately from W0's `/v1/auth/*` migration.

Reconciliation items surfaced in README rather than silently edited in W0:

1. Agreed company `{data,meta:{nextCursor}}` versus W0 currently `{data,nextCursor}` and unwrapped single resources. Starter uses agreed envelope.
2. Agreed change-notice `{eventId,resource,action}` versus W0 SSE `id/event/data:{id,type,occurredAt,data}`. Needs explicit transport mapping/agreement.
3. Starter search/direction/assigneeId map to W0 q/order/assignee; array filters repeat keys. AI-state/channel filters and building/channel/mode row projections require confirmation.
4. Canonical mutation bodies need structured tool input, verification evidence, feedback target/rationale, and clientMessageId; local facade inputs are not ready-made wire bodies.
5. Workspace snapshot cursor/replay-gap recovery and saved-view editing need confirmation.

## Validation commands and results

Default machine runtime: Node `v22.23.2`; target is Node 24. pnpm is not initially on PATH. Used Corepack with `COREPACK_HOME` in TEMP to avoid its denied default user cache.

1. `corepack pnpm --version` with temp COREPACK_HOME → `10.30.3`.
2. `corepack pnpm install --frozen-lockfile --ignore-scripts --store-dir .pnpm-store` → exit 0, 330 packages, lockfile unchanged. Node 22 engine warnings. Store is local/ignored; no dependencies committed. Corepack shims were later created only under TEMP for nested pnpm scripts.
3. `corepack pnpm --filter @arbio-station/web typecheck` → exit 0 (`tsc --noEmit`). Rechecked after tests/components were added. Also passed as part of broader Node 24.19 root typecheck.
4. `corepack pnpm --filter @arbio-station/web test` → exit 0. Final filtered result:

```text
Test Files  23 passed (23)
     Tests  130 passed (130)
  Duration  6.78s
```

5. `corepack pnpm --filter @arbio-station/web build` → exit 0:

```text
vite v8.4.0
2548 modules transformed
built in 1.23s
index JS 972.53 kB (gzip 254.93 kB)
warning: some chunks > 500 kB
```

This builds the existing routed application; starter is intentionally unwired. Its compilation is covered by typecheck.

6. Custom documentation checks → README local links OK; exactly 13 numbered sections; all S-001–S-017 checklist rows present. AGENT_CONTEXT word count 640.
7. `git diff --exit-code HEAD -- [existing staff files] apps/web/src/App.tsx packages/contracts docs/api docs/adr apps/api` → exit 0, no output. `rg workspace-next apps/web/src/App.tsx apps/web/src/main.tsx` → no matches. No existing code changed.
8. `git status --short`:

```text
?? apps/web/src/staff/workspace-next/
?? docs/handoff/
```

### Broader check (not green)

Discovered an already installed Node `v24.19.0` and used it via process-local PATH, with TEMP Corepack shims, to run `corepack pnpm check`.

- All five workspace typechecks passed (tickets, api-client, API, voice, web).
- Configured lint passed: tickets 137 files, api-client 11, API 76. Voice/web scripts only echo no linter configured.
- tickets tests: 37 files / 265 tests passed.
- api-client tests: 1 file / 5 tests passed.
- API tests: **11 failed files / 10 passed**, **3 failed / 107 passed / 41 skipped tests**. Repeated `HookTimeoutError: Hook timed out in 10000ms` creating test apps/databases, plus `review-fixes.test.ts` cleanup `Cannot read properties of undefined (reading 'close')` after setup timeout. Total API run 85.86s. Root check exit 1; recursive first-failure stops downstream test completion.
- Representative failures: audit-routes, backup-code, demo, health, review-fixes, seed, station, voice-guest-token suite setup; auth/password-only-session, hash-chain/reordered-rows and stream/staff-only beforeEach timeout.

No API source/test/config was changed. These results are outside H1's allowed editing scope; they need manager/backend/tooling diagnosis on the pinned runtime. Do not read this report as a green full-monorepo check. Filtered web tests are independently green.

## Commit blocker and manager handoff

Attempted two-step staging/commit workflow. Staging failed before any commit hook could run:

```text
git add apps/web/src/staff/workspace-next
fatal: Unable to create 'D:/Arbio-Station/integration/.git/worktrees/handoff-staff-ui/index.lock': Permission denied
```

`Get-Acl` shows explicit Deny entries for the sandbox SID on `.../.git/worktrees/handoff-staff-ui` for Write/Delete and inherited descendants. No ACL/security bypass or alternate Git index/ref manipulation was attempted. Approval policy is never; cannot elevate. No commit exists to cherry-pick: manager must stage the 17 files from this worktree after restoring authorized metadata access.

Independent gate: `.githooks/pre-commit` requires exactly `.nvmrc` **24.22.3**, while installed runtimes found are 22.23.2 and 24.19.0 (plus 20.18.0). Tried downloading the exact Node binary to TEMP; HTTPS connection failed. Hook was not bypassed or modified. Run checks/commits on the correct manager runtime once Git metadata is writable.

Suggested small commits, both ending with the required trailer:

```text
feat(web): add isolated staff workspace handoff scaffold

Co-Authored-By: Codex H1 (via Arbio orchestrator)
```

Stage only `apps/web/src/staff/workspace-next/**` for that commit, then:

```text
docs: add human staff workspace implementation handoff

Co-Authored-By: Codex H1 (via Arbio orchestrator)
```

Stage only `docs/handoff/staff-workspace/**` for the second. Do not push from this agent's session. Separate reviewer/integration/Aikido gates remain manager-owned; no reviewer or runtime UI signoff is claimed.

Local housekeeping: generated .pnpm-store is ignored through local Git exclude (not a tracked change). Automatic approval review rejected an optional recursive cache cleanup command as `blocked by policy`; cache was left intact, not deleted via another mechanism. No secrets printed/committed; demo login was documented but not executed.
