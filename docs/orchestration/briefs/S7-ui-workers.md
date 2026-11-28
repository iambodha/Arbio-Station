# Brief S7 — Review + API wiring plan for the human-built staff workspace (`origin/UI_for_workers`) — READ-ONLY

Worktree `D:\Arbio-Station\.wt\ui-workers` (detached at `origin/UI_for_workers`, 18 commits by the human teammate
yashveer-ux on top of c3401bf). Do not edit or commit.

## Context
The project owner's friend built the support/staff UI: operations sheet → 3-panel case workspace (evidence / timeline +
approvals / copilot), against a mock client (`apps/web/src/staff/client.ts` `StaffWorkspaceClient`, `staff/types.ts`,
`staff/mock/*`), with his own spec `docs/superpowers/specs/2026-11-28-staff-workspace-design.md`, plan, and mockup.
Meanwhile agents wrote the canonical API contract: `D:\Arbio-Station\.wt\w0b-contracts\packages\contracts\src\**` and
`D:\Arbio-Station\.wt\w0b-contracts\docs\api\openapi.yaml` (126 operations; `{data, meta}` lists; projections
`projections/staff.ts`: OperationsRow, CaseWorkspace, EvidenceItem/Source, TimelineItem, ApprovalCard, ActionView,
AgentRunView; streams `api/streams.ts`; operation table `api/operations.ts`). Reports: `D:\Arbio-Station\orchestration\
reports\W0-contracts.md`, `W0b-contract-followups.md`, `S3-web.md`.

## Produce `D:\Arbio-Station\orchestration\reports\S7-ui-workers.md`
1. `VERDICT: APPROVE | APPROVE WITH NITS | CHANGES REQUIRED` for merging his branch into `rebuild` as-is (mock mode).
   Code review: correctness, a11y, state handling, security (no secrets/PII, no bundled dataset imports — check he did NOT
   import `arbio_data` or `domain/data.ts` into staff), tests. Run `pnpm install` + `pnpm --filter @arbio-station/web
   typecheck test build` and paste tails. He REMOVED inbox/tree/buildings — list what legacy staff features were dropped and
   whether anything important (login/TOTP, guest-link tool, demo bar) was lost.
2. Merge-risk: run `git merge-tree --write-tree origin/rebuild origin/UI_for_workers` (and against
   `D:\Arbio-Station\.wt\w0b-contracts` HEAD's branch `rb/w0b-contracts`) and list conflicting paths (W0b renamed imports in
   apps/web to `@arbio-station/voice-contracts` and changed web aliases).
3. **Wiring map**: table — his client method / type → contract operationId(s) (method + path) + contract schema; field-by-field
   mapping for OperationsRow, CaseWorkspace, SourceRecord, Decision/ApprovalCard, CaseCommand, CopilotStreamEvent,
   WorkspaceEvent, Feedback, Actor/me; mismatches classified as (a) adapter can map, (b) contract should add an optional
   field/operation (propose exact additive change), (c) UI should change. Note his events/live model vs contract SSE frames.
4. A concrete implementation plan for `createApiClient(): StaffWorkspaceClient` (file list, mapping functions, error
   mapping problem+json → his `Problem`, idempotency keys, SSE subscribe/reconnect), sized for one agent.
