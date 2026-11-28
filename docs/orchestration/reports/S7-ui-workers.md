# S7 — Staff workspace review and API wiring plan

VERDICT: APPROVE WITH NITS

This verdict is for merging the human branch **as a mock-mode UI**, with `VITE_STAFF_MOCK=1`. It is not approval to replace working staff operations in a live deployment. Without that flag, login still runs but the new workspace deliberately throws `Staff workspace API not wired yet`. The design explicitly chose that limitation. The new surface implements the intended operations sheet and evidence / case / copilot layout convincingly enough to preserve and integrate. API wiring requires several UI changes and small contract additions; it is not just swapping a factory.

Reviewed 2026-11-28, agent Codex S7. Read-only source review: no source edits, commits, pushes, branch switches, or merges. Only this report, validation logs, installed dependencies/build outputs, and an orchestration-local Corepack cache were written. `pnpm install` ran the repository's existing prepare hook (`git config core.hooksPath .githooks`). Final worktree `git status --porcelain` and `git diff --numstat` were empty.

## 1. Scope and verification

- UI HEAD / `origin/UI_for_workers`: `422dae9e4ae5233ed290b5f6f0a437c0091325cb`.
- `origin/rebuild`: `700049fd1dea4acf8b90b6ae3f580fff72af9d43`.
- UI merge base: `c3401bffbd1bbcebdc65ecc875844dd181723030`.
- W0b advanced during review: initial `rb/w0b-contracts` was `b44d5b2586dcfce749d0f1b8555e1a9fe9e2ae23`; final branch/worktree HEAD was `3b00779ecfec326465e04b071875ed14131fefbd`. Repeated merge analysis against the final HEAD. Its unrelated uncommitted `packages/contracts/src/api/openapi.ts` change was observed and left untouched; merge-tree assesses committed heads only.
- Read the human design/implementation plan, mockup structure, relevant blueprint S-001–S-017, A-019/A-020, evidence/privacy requirements, and W0/W0b/S3 reports. Canonical mapping below comes from W0b `packages/contracts/src/{projections/staff.ts,api/operations.ts,api/bodies.ts,api/streams.ts,api/pages.ts,pagination.ts,entities/*,actor.ts,problem-details.ts}` and `docs/api/openapi.yaml`.

### Commands and actual results

Plain `pnpm` was absent from PATH. The first `corepack pnpm` attempt failed because Corepack tried to create its cache outside writable roots (`EPERM ... AppData/Local/node/corepack/v1`). Setting a task-local cache resolved it:

```powershell
$env:COREPACK_HOME='D:\Arbio-Station\orchestration\.corepack'
corepack pnpm install
corepack pnpm --filter @arbio-station/web typecheck
corepack pnpm --filter @arbio-station/web test
corepack pnpm --filter @arbio-station/web build
```

The three web scripts were invoked separately, so a single script did not accidentally receive the other script names as arguments. All four exited 0. Runtime Node `v22.23.2`, pnpm `10.30.3`; package target is Node 24 and emitted engine warnings. Node 24 itself was not tested. Full captured logs: `orchestration/reports/S7-{install,typecheck,test,build}.log`.

Install tail:

```text
Progress: resolved 330, reused 0, downloaded 327, added 330, done
.../esbuild@0.28.2/node_modules/esbuild postinstall: Done
.../esbuild@0.25.12/node_modules/esbuild postinstall: Done
.../esbuild@0.18.20/node_modules/esbuild postinstall: Done
. prepare$ git config core.hooksPath .githooks
. prepare: Done
Ignored build scripts: protobufjs@7.6.6.
Done in 1m 29.1s using pnpm v10.30.3
```

Typecheck tail:

```text
> @arbio-station/web@0.1.0 typecheck D:\Arbio-Station\.wt\ui-workers\apps\web
> tsc --noEmit
EXIT=0
```

Test tail:

```text
RUN  v5.1.2 D:/Arbio-Station/.wt/ui-workers/apps/web
Test Files  31 passed (31)
     Tests  174 passed (174)
  Start at  23:14:44
  Duration  11.42s (transform 47%, import 37%, tests 15%, worker 1%)
EXIT=0
```

Build tail (warning text normalized from PowerShell's stderr formatting):

```text
(!) Some chunks are larger than 500 kB after minification. Consider:
- Using dynamic import() to code-split the application
- Use build.rolldownOptions.output.codeSplitting to improve chunking
- Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
✓ built in 7.31s
[PLUGIN_TIMINGS] JavaScript callbacks ran for 2.4s of the 7.3s build (33%).
EXIT=0
```

No interactive browser, screen-reader, axe, 1,000-row benchmark, backend integration, or live SSE test was run. Passing SSR/string-render tests do not establish those outcomes.

## 2. Review findings

These are follow-ups for a mock merge; the first three must be resolved before API enablement.

1. **P2 — Mutation retry keys are not tied to the request body.** `apps/web/src/staff/case-workspace/useWorkspace.ts:51–63` caches by `${cardId}:${decision}`. After an ambiguous failure, changing an Edit form and submitting again reuses the key with different input. Canonical API returns `idempotency_key_reused` (422), or a replay of the earlier result for an unchanged request. `CorrectStation.tsx` similarly retains one key while the user can edit the failed submission. Keep an immutable payload/key pair for retries; issue a fresh key for a changed intent. Add a meaningful changed-body-after-timeout test.
2. **P2 — Only fetches are fenced across case changes.** `useWorkspace.ts:32–40` correctly rejects stale workspace fetches. The mutation callbacks at 57–59 and copilot loop at 80–94 have no case-generation/abort check. If the same route component switches case ID while an old ask is active, old text and completion can update the new case's local state; the old finally block calls the new `refetch.current` and resets its asking/pending state. Abort iteration/network on cleanup, capture the refetch for the initiating generation, and fence every async state write. Ordinary Back unmounts do not by themselves prove a visible cross-case error; this is a source-level race, especially relevant to future next/previous-case navigation.
3. **P2 — Commands/decisions can overlap with conflicting intent.** `WorkspaceHeader.tsx` disables only the matching command; `ApprovalCard.tsx:97` disables take-over using the card's pending bit, not `cmd:takeOver`. A take-over and approval can run concurrently. Add a case mutation guard or explicit compatibility rules plus server version handling. The mock checks command permissions at execution time, but offers no version precondition and cannot model the API's 412 conflicts.
4. **P2 — Important fields exist but are not displayed.** Approval `impact` and `lifecycle` are defined/populated but not rendered by `timeline/ApprovalCard.tsx`. `WorkspaceHeader.tsx` also omits `row.caseState` despite the spec. Render impact and authoritative action state; distinguish authorization from confirmed execution. Existing mock copy says “authorized” / “executing” and labels the receipt simulated, which is appropriate, but should not substitute for actual receipt status.
5. **P2 — Table position is approximated, not preserved.** `OperationsSheet.tsx:110,135–141` and `WorkspaceHeader.tsx:9–13` preserve query and selection in router state, then center the selected row. They do not restore exact scrollTop. `loadAllPages()` eagerly loads all matches, has no AbortSignal or repeated-cursor protection, and renders all rows with CSS `content-visibility`; this is not measured virtualization. Save scroll offset in a parent/cache and use incremental paging/virtualization before claiming S-001/S-004 at scale. A query change retains old rows until replacement arrives without a refresh indicator.
6. **P2 — Accessibility follow-ups.** Real table headers, `aria-sort`, labelled inputs, native modal dialogs, error/status roles, textual state labels and reduced-motion classes are good. Rows themselves have no focusable case link; global j/k/arrows and Enter are the only keyboard route into them, and selection changes are not announced. Arrow keys also intercept on focused toolbar buttons/summaries. Give each case a real link and scope shortcuts to the sheet. Narrow-view `role=tab` controls need associated tabpanels, IDs/controls and tab keyboard behavior; current `CaseWorkspace.tsx:46–52` only supplies selection/click. The nested `<main>` inside StaffApp's `<main>` should become a section. Manual focus, contrast and small-screen checks remain outstanding.
7. **P3 — Filter option discovery is limited to current results.** `SheetToolbar.tsx` derives properties, people and AI states from the current page/view. An absent property/person cannot be selected until switching to a broader view. Use server facets/directory data, not filtered results, in API mode.
8. **P3 — Mock behavior is intentionally shallow.** `commandsFor()` can offer commands on terminal fixtures; default mock client never injects failures unless configured/test-triggered; feedback only appends a note and does not persist its rationale/target; copilot replies are scripted, even while agent mode is paused. Treat these as UI simulation, not evidence that policy/execution/history requirements work. The copilot’s “same agent as voice” label is an intended architecture claim, not an implemented integration.

### Security / data review

`rg -n 'arbio_data|domain/data' apps/web/src/staff` returned **no matches**. The new staff mock fixtures are handwritten TS literals, not dataset imports. `staff/api.ts` removed the legacy tickets import. New source text is rendered as React text; there is no `dangerouslySetInnerHTML` in staff, and citation parsing only creates buttons for known `[E<number>]` identifiers. The source viewer uses a native dialog and text rendering. Fixture review found no credentials or door/access-code values; names/initials and reservation-looking references are synthetic demo context. No secrets were copied into this report.

This is **not a clean security bill for the complete app bundle**: `App.tsx` eagerly imports guest and staff routes, and existing guest `domain/data.ts` / mock clients still import the data pack, as S3 and the web README already warn. This branch does not create a new staff import path into that pack, but opening the shared app can still download existing guest-side data. `client.ts` also statically imports the staff mock implementation; isolate it with a dynamic import or build-time-separated entry for production. Never deploy this mock build with real confidential data. `VITE_STAFF_MOCK` is a build-time simulation flag, not an authorization control. Server authorization/source redaction remains mandatory.

### What was removed / retained

| Legacy capability | Result |
|---|---|
| Inbox live queue + one-tap decisions | Deleted `staff/Inbox.tsx`; replaced by mock operations sheet and per-case decisions. Legacy live API queue is no longer reachable from the UI. |
| Multi-select batch confirmation and per-card policy denials | Removed with `confirmSelected`, `batchConfirm`, `resultsByCard` and their tests. No bulk replacement yet (explicit v1 non-goal). |
| Choosing an explicit recommended alternative; required rejection reason | Removed. New cards show alternatives as text and Reject sends no reason. Required reason must return for canonical API wiring. |
| Ticket tree, parent/child drilldown, subticket/blocker/owner detail | Deleted `staff/TicketTree.tsx` and `/staff/tickets/:ticketId`; old deep links now hit NotFound. New flat workspace does not expose all hierarchy. |
| Cross-team handover acceptance/decline; escalation to building incident | Removed from UI. New Claim/Release/Take over/Escalate are not equivalent to these capabilities. Restore selected flows later against canonical commands. |
| Building list/detail, occupancy/free units/next arrivals/7-day view, next actor and grouped open tickets | Deleted `staff/Buildings.tsx` and both building routes; explicit design non-goal, meaningful operational functionality lost. |
| Login, authenticator challenge, MFA-required gate, sign-out | Retained in `StaffApp.tsx`; mock mode explicitly bypasses auth. MFA setup remains an instruction to ask a lead, as before; no new enrolment UI. |
| Guest-link tool | Retained in the real-mode “More tools” details menu, hidden in mock mode. Reservation entry and link/copy flow remain; workspace does not provide a reservation-prefilled shortcut. |
| Demo reset/advance bar and Berlin-time presets | Retained inside that menu, real mode only, gated by demo mode + lead. Hidden in mock mode. |

Unit tests cover pure query/serialization/view counts, mock mutations/idempotency/failure injection, pagination aggregation, citations, chips, and SSR rendering of panels. Removed batch/legacy tests reflect deleted features. There are no mounted lifecycle tests for `useWorkspace`, native dialog/keyboard interaction tests, or actual network adapter tests yet.

## 3. Merge risk

Executed without checking out or modifying either branch:

```text
git merge-tree --write-tree origin/rebuild origin/UI_for_workers
7eace1a203a6ec307e42fe79cd69ca2b86a67ca4
exit 0; conflicting paths: NONE

git merge-tree --write-tree rb/w0b-contracts origin/UI_for_workers
6e905210d5a3dd738a56c8001e47e98b4dbbfb43
exit 0; conflicting paths: NONE
```

The initial older W0b head also merged cleanly (`decd6ca972d690ee6a2c5ef3e82b3f9876d79d1f`). W0b renames imports in existing guest/voice-linked web files and changes `apps/web/{tsconfig.json,vite.config.ts,vitest.config.ts}` aliases; the human UI mostly adds `staff/**`, removes legacy staff screens and changes `App.tsx`. There is no textual conflict at the inspected heads. Keep W0b aliases: canonical contracts → `packages/contracts/src/index.ts`; voice contracts → `apps/voice/packages/contracts/src/index.ts`. Import canonical schemas from `@arbio-station/contracts`, never the old voice alias. Re-run checks on the manager's combined candidate: merge-tree is not a typecheck and does not include other agents' uncommitted work or later branch movement.

## 4. Client → operation wiring map

Single resources are **bare objects**. Only lists use `{data, meta:{nextCursor,limit,hasMore}}`. UI `{total,viewCounts}` is not currently part of contract metadata. Every non-GET below requires `Idempotency-Key`; case commands additionally require the case `If-Match` version/ETag. Authentication exceptions are separately listed in `api/operations.ts`.

| StaffWorkspaceClient method | operationId — HTTP path | Contract input / output |
|---|---|---|
| `me()` | `getMe` — GET `/v1/me` | `Me` containing Actor, scopes, tenant, runtime |
| `listCases(q)` | `listCases` — GET `/v1/cases` | Operations query + cursor/limit → `OperationsRowPage` |
| `getWorkspace(id)` | `getCaseWorkspace` — GET `/v1/cases/{caseId}`; `listCopilotMessages` — GET `/v1/cases/{caseId}/copilot/messages` | `CaseWorkspace` + `ConversationTurnPage`; paginate preview evidence/timeline via `listCaseEvidence` GET `/v1/cases/{caseId}/evidence`, `listCaseTimeline` GET `/v1/cases/{caseId}/timeline` |
| `getSource(id)` | `getSource` — GET `/v1/sources/{sourceId}` | `EvidenceSource` (Source + provenance/content/redactions) |
| `decide(id,'approve',body,key)` | `approveApproval` — POST `/v1/approvals/{approvalId}/approve` | `ApproveRequest` → `ApprovalDecisionResult` |
| `decide(id,'modify',body,key)` | `modifyApproval` — POST `/v1/approvals/{approvalId}/modify` | `ModifyApprovalRequest` (`input`, required `note`) → same result |
| `decide(id,'reject',body,key)` | `rejectApproval` — POST `/v1/approvals/{approvalId}/reject` | `ReasonRequest` (required `reason`) → same result |
| card take-over (missing client method) | `takeOverApproval` — POST `/v1/approvals/{approvalId}/take-over` | `OptionalNoteRequest` → same result; cancels this action, pauses agent, assigns me |
| `command(id,'claim'/'release',key)` | `claimCase` / `releaseCase` — POST `/v1/cases/{caseId}/claim` or `/release` | `EmptyRequest` / `OptionalReasonRequest` → `CaseCommandResult` |
| `command(id,'escalate',key)` | `escalateCase` — POST `/v1/cases/{caseId}/escalate` | `EscalateCaseRequest` → `CaseCommandResult` |
| `command(id,'takeOver'/'handBack',key)` | `setCaseAgentMode` — POST `/v1/cases/{caseId}/agent-mode`; optionally `claimCase` separately | `SetAgentModeRequest` `{mode:'paused'|'autonomous'|'assist',reason?}` → `CaseCommandResult`; does not promise mock's combined ownership/supersession effects |
| `askCopilot(id,{text})` | `postCopilotMessage` — POST `/v1/cases/{caseId}/copilot/messages`; `streamCopilotEvents` — GET `/v1/cases/{caseId}/copilot/events` | `PostCopilotMessageRequest` → `CopilotMessageAccepted` (202); `AgentStreamEvent` SSE |
| `askCopilot(id,{command})` | `startAgentRun` — POST `/v1/cases/{caseId}/agent-runs`; `streamAgentRunEvents` — GET `/v1/agent-runs/{runId}/events` | `StartAgentRunRequest` → `AgentRunAccepted` (202); `AgentStreamEvent`. `getAgentRun` GET `/v1/agent-runs/{runId}` → `AgentRunView` for recovery |
| `sendFeedback(id,f,key)` | `createFeedback` — POST `/v1/feedback` | `CreateFeedbackRequest` → `Feedback` (201) |
| `subscribe(on,onLive)` | `streamStaffEvents` — GET `/v1/events`; optionally `streamCaseEvents` — GET `/v1/cases/{caseId}/events` | `ChangeNoticeFrame` / `DomainEventFrame` |

### Field mapping and mismatch decisions

Classification: **(a)** adapter can map honestly; **(b)** propose additive optional contract field/query; **(c)** UI/type/interaction should change. A field marked (b) is a proposal, not an available server behavior. Do not fill missing facts with fixture values.

#### OperationsRow and CaseQuery/Page

| UI field(s) | Canonical source / required treatment |
|---|---|
| `caseId`, `title`, `updatedAt`, `pendingApprovals` | (a) direct OperationsRow fields. Preserve canonical IDs unmodified. |
| `ref` | (a/c) display full caseId as fallback; no distinct human ref exists. Optional `ref?: string` on OperationsRow only if product requires a separate stable reference (b). |
| `property` | (a) `property?.name ?? '—'`; keep property ID alongside display label for filtering. Current strings sometimes combine unit/property. |
| `guestInitials` | (a) derive initials from `guest.displayName`, null if absent; do not render full name in the table. |
| `priority` | (c) UI P1/P2/P3 has only three levels; canonical urgent/high/medium/low has four. Adopt all four canonical values and labels in chips/filter/query. Do not silently collapse medium/low or guess whether P1 means urgent or high. |
| `caseState` | (a) OperationsRow.state; state literals already match. |
| `aiState` | (c) adopt canonical working/waiting_on_tool/awaiting_approval/needs_human/idle/paused_by_human/degraded. Working alone cannot distinguish investigating/acting/verifying; caseState can supply secondary text. paused_by_human corresponds to mock paused; idle must not become done unless the case is actually terminal. awaiting_approval and degraded need their own visible labels. |
| `needsHumanReason` | (b) optional `needsHumanReason?: EscalationReason|null` on OperationsRow, supplied from the case escalation/plan. Workspace can use case.escalation.reason. (c) extend UI reason union to include budget_exhausted; never default a missing reason to policy. |
| `needsHumanReason` | Not present in OperationsRow. Workspace Case.escalation.reason is authoritative when opened. (b) add `needsHumanReason?: EscalationReason|null` to OperationsRow; (c) extend UI reason enum to include budget_exhausted. Missing is unknown, not policy. |
| `nextAction`, `dueAt` | (a) nextAction?.label with empty-state dash; sla.dueAt for SLA. Keep nextAction.dueAt separate when displaying the next-step deadline. |
| `waitingOn` | (c) adopt guest/external_party/owner/provider/internal_team/timer. A coarse adapter could map external_party to vendor, owner/internal_team to staff, provider/timer to system, but that loses actionable distinctions; preserve canonical values instead. |
| `assignee` | (a) assignee.staffId→Actor.id, displayName→name, derive initials; null remains unassigned. |
| `confidence` | (c) nullable canonical confidence must show unknown, not zero and not `.toFixed()` on null. Preserve numeric 0–1 values. |
| `channel` | No channel in OperationsRow, and a case can link multiple conversations. (b) optional `primaryChannel?: ConversationChannel|null` on OperationsRow, with documented primary-conversation semantics; (c) UI allows unknown/multiple and canonical channel values rather than inventing voice or chat. In workspace derive actual turn channels from conversations. |
| `runtimeMode` | (a) Me.runtime.mode for deployment badge; not present per row. Per-action adapter mode/receipt provenance can differ in sandbox; preserve those separately. Never default a missing runtime to live. |
| `priority` | (c) canonical `urgent|high|medium|low` vs UI `P1|P2|P3`: use four priorities in UI. Merging medium/low into P3 loses sorting/filter identity. |
| `caseState` | (a) `state`, identical state enum. |
| `aiState` | (c) use canonical `working|waiting_on_tool|awaiting_approval|needs_human|idle|paused_by_human|degraded`. UI splits working into investigating/acting/verifying and has no idle/degraded. Can derive an extra display phase from case state, but never equate idle with done. |
| `needsHumanReason` | (b) add `escalationReason?: EscalationReason|null` to OperationsRow; detail exists on workspace `case.escalation.reason`, not table row. (c) UI enum must include `budget_exhausted`. |
| `nextAction` | (a) `nextAction?.label ?? '—'`, preserve null semantics. |
| `waitingOn` | (c) use canonical `guest|external_party|owner|provider|internal_team|timer|null`; collapsing all of these to vendor/staff/system loses operational meaning. |
| `dueAt` | (a) `sla.dueAt`, not `nextAction.dueAt`; also retain `sla.risk` for authoritative risk view. |
| `assignee` | (a) `{id:staffId,name:displayName,initials:derive(displayName)}`; null remains null. |
| `confidence` | (c) nullable number in canonical row; support unknown in ConfidenceBar and sort. Never coerce null to 0 confidence. |
| `channel` | (b) add `channel?: ConversationChannel|null` to OperationsRow, defining which linked conversation is primary. Until then hide/unknown (c); table row has no channel, and IoT/system intake is not necessarily a conversation channel. |
| `runtimeMode` | (a) `Me.runtime.mode` for deployment-wide badge. For action outcome labeling use actual receipt adapter mode; sandbox can contain simulated adapters. |
| `view`, `search`, `cursor`, `dir` | (a) `view`, trimmed nonempty `q`, optional cursor, `order`; same five views exist, two extra canonical views can be exposed later. |
| `sort` | (a) priority→priority, dueAt→sla, updatedAt→updated. (b) extend OperationsSort with `confidence|property|title` if preserving UI sorts; otherwise remove those sort buttons (c). Do not locally sort one server page. |
| `filters.property`, `filters.assignee` | (c) use IDs rather than names. Existing API supports only one propertyId and one assignee (including me/unassigned). (b) optional repeated `propertyIds` and `assigneeIds` query fields on listCases, reject mixing singular/plural equivalents. |
| `filters.priority`, `filters.aiState` | (a/c) repeated canonical priorities after enum fix. (b) add repeated `aiState?: AiState[]` listCases query; currently no AI-state query. |
| terminal filtering | (c) explicit case-state filter or recently_resolved view. Mock currently uses “done” AI filter to reveal terminals; API state is independent of AI state. |
| `Page.meta.nextCursor` | (a) direct; canonical meta also has limit/hasMore. |
| `Page.meta.total`, `viewCounts` | (b) specialize OperationsRowPage meta with optional `total?: integer>=0`, `viewCounts?: Partial<Record<OperationsView,integer>=0>>`, documented as current non-view filters applied, counts per view. (c) UI supports unavailable counts; do not invent zero or fetch five full portfolios just for counters. |

#### CaseWorkspace, evidence and timeline

| UI field(s) | Canonical source / treatment |
|---|---|
| `row` | Canonical workspace contains Case, not OperationsRow. (b) add optional `operationsRow?: OperationsRow` to CaseWorkspace, generated consistently with list projection. This avoids an all-cases lookup and makes direct deep links correct. Do not rely on a previously opened table. |
| `brief`, `briefAt` | (a/c) `brief?.summary`, `brief?.generatedAt`; support a missing brief/time in UI instead of inventing one. |
| `plan: PlanStep[]` | Canonical Plan has rationale/caseUpdate/evidenceNeeded/proposedActions/followups, no ordered execution steps. (c) render those structured sections and real ActionView states. If ordered steps are product-required, (b) add `planSteps?: Array<{id:string,label:string,status:'done'|'current'|'todo',at:UtcTimestamp|null,note:string|null}>` to workspace projection, supplied by backend, not guessed from array order. |
| `approvals`, `timeline`, `evidence` | (a) approvals direct mapped; timeline/evidence are paged previews `.data`. Follow nextCursor using corresponding list endpoints, merge by stable ID. Prefer load-more UI to unbounded eager fetching (c). |
| `context.unit`, `guestName`, `reservationRef`, `stay` | (a/c) authorized `stay.unit.name`, minimized guest display name, `stay.reservation.id` (or actual external ref when present), formatted check-in/out dates. All stay/guest/unit/property may be absent: display unknown, no demo fallbacks. A multi-reservation case cannot be flattened to an arbitrary guest. |
| `allowedCommands` | (b) optional `allowedCommands?: Array<'claim'|'release'|'escalate'|'takeOver'|'handBack'>` on CaseWorkspace, computed server-side from principal, scopes, state and policy. Missing → hide consequential controls (c), not allow-all. |
| `copilot` | (a) separate `listCopilotMessages` pages for current staff's case conversation; map turns. Workspace itself does not contain copilot history. Run progress/drafts/citation-validation metadata are not all recoverable from ordinary turn history; see stream section. |
| Evidence `id`, `sourceId` | (a/c) evidenceId and sourceId. UI citation parser only accepts E1 etc. Prefer canonical evidence IDs + separate display label and structured citations; never let a re-ranked E1 point at a different source. If retaining E labels, maintain a stable per-case ID↔label map across all pages/refreshes and rewrite only known citation references. |
| Evidence `type` | (a/c) map device_event→telemetry, case/incident/resolution→past_case, repair_job→repair, policy→policy, knowledge_article→knowledge, contact→contact, message/email/conversation→conversation. Add `other` UI fallback; vendor is not a canonical source type. Preserve original sourceType/kind. |
| Evidence `title`, `excerpt`, `relevanceReason` | (a) direct. |
| Evidence `score`, `recordedAt` | (c) canonical score/sourceTimestamp nullable; allow missing score/time rather than `.toFixed()` on null or fake timestamps. |
| Timeline `id`, `at`, `label`, `detail`, `actor` | (a) id, at, title, detail, ActorRef→display label. (c) retain onBehalfOf separately to show human accountability. |
| Timeline `kind`, `tone` | (a/c) state_change→state, action→tool, approval/receipt/message/note direct; preserve verification/handoff/followup/link/external/plan via new UI kinds or explicit labelled fallback. Tone is presentation derived from event kind/outcome, not an authoritative success signal. |
| Timeline `turn` | (a) join `refs.turnId` to recentTurns by ID. Turn id, acceptedAt/observedAt, speaker assistant→station; channel from matching conversation; text.translation.text or text.original; originalText only when translation displayed; language from text.language. (c) support system speaker and missing linked turns. Deduplicate turn/timeline entries. |

#### SourceRecord

| UI field | Mapping |
|---|---|
| `sourceId`, `title` | (a) `EvidenceSource.source.id`, `.title`. |
| `origin` | (a) formatted provenance.system + optional externalRef; never turn arbitrary source text into an executable URL. |
| `recordedAt` | (c) nullable source.sourceTimestamp; distinguish captured/imported time rather than silently claiming import time was occurrence time. |
| `visibility` | (c) adopt guest/staff/restricted/secret display enum; internal is not canonical. Restricted must remain visibly restricted. Secret source content must never be returned by server; fail closed if received. |
| `body` | (a) content.text; format messages with author/time; format record.fields as labels/values. Plain text remains safe. |
| missing provenance details | (c) extend SourceViewer to show version, supersededBy/freshness, provenance importedAt/contentHash, redaction indicators. Do not throw away the evidence validation fields the contract already supplies. |

#### Decision / ApprovalCard / CaseCommand

| UI field | Mapping / mismatch |
|---|---|
| `id`, `caseId`, `title` | (a) approvalId, caseId, action.label. Keep actionId separately for ActionView join. |
| `policyReason`, `impact`, `rationale` | (a) policy.reason, impact.summary, recommendation.text; include action.preview and show requiredApprover in UI (c). |
| `cost`, `riskIfSkipped`, `alternatives`, `expiresAt` | (a) localized Money, consequenceIfIgnored (nullable), alternatives label/preview/cost, expiresAt. UI must allow missing risk rather than fabricate it. |
| `evidenceIds` | (a) approval.evidence[].evidenceId, using the same citation mapping as LEFT. Include card evidence absent from initial workspace page. |
| `eta` | Not provided. (c) allow null; only show ETA when explicit tool/output data supplies one. Optional `eta?: UtcTimestamp|null` on ApprovalCard is an additive option (b), not inferred from expiry. |
| `runtimeMode` | (a) deployment mode for pending intent; actual receipts determine simulated/sandbox/live execution provenance. |
| `status` | (a/c) pending→open, approved→approved, rejected/expired direct; canonical modified/taken_over/cancelled need distinct UI statuses (preferred), not silently all “approved”. Superseded is a mock-only status. |
| `lifecycle`, `outcome` | (a/c) join ActionView by actionId, use canonical ActionState. The six UI literals already match a subset; add awaiting_approval/rejected/cancelled. execution_* names belong to events, not ActionState values. Show receipt/failure details, not a fabricated outcome string. |
| `allowedDecisions`, `editableFields` | Missing. (b) add optional `allowedDecisions?: Array<'approve'|'modify'|'reject'>` and `editableFields?: Array<{key:string,label:string,kind:'text'|'datetime'|'money'|'select',value:string,options?:string[]}>` to ApprovalCard. Server provides tool-aware keys and authorized decisions; UI defaults to no decisions if absent. Typed conversions/validation must follow actual tool input schema; all string edits are not valid JsonObject tool values. |
| `Decision` body | (a) approve note. (c) Reject needs required reason; Edit needs required note and complete typed input merged from action.input using permitted fields. Preserve ISO/timezone and money units; current datetime slicing drops the offset. Add reason/note forms. |
| `claim`, `release` | (a) canonical endpoints; release optional reason. Store ETag for If-Match. |
| `escalate` | (c) collect reason enum + nonempty detail (+ optional routeToTeam). Mock's “set P1 / to lead” is not the contract's needs_human escalation. Extend command signature with typed optional/required body, not a made-up reason. |
| case `takeOver`, `handBack` | (c) case agent-mode changes pause/resume, not atomic claim/cancel/supersede. Relabel case command as Pause/Resume if using existing endpoints. Card Take over must pass approvalId to takeOverApproval (new client `takeOverApproval(...)` method), not call case-wide command. Do not emulate atomic takeover using multiple uncoordinated calls. Resume mode should be explicitly selected/preserved, not always assumed autonomous. |

#### CopilotStreamEvent / WorkspaceEvent / Feedback / Actor

| UI field/event | Mapping / mismatch |
|---|---|
| `{type:'step',step}` | (a/c) run.step data.step.summary→label, stable key `(runId,seq)`; derive running/completed from duration/outcome where available. ToolStep needs an ID; labels can repeat. |
| `{type:'text',text}` | (a) copilot.delta.data.delta, correlate runId/turnId and seq. Dedupe before appending. |
| `{type:'done',message}` | (a/c) copilot.message → final ConversationTurn; role assistant→station, text.original/translation, at acceptedAt, ID turn.id. Retain citations, unsupportedClaims, proposedActionIds; UI currently discards all three. Final message is authoritative and replaces partial text. run.completed alone is not a final copilot answer. |
| `{type:'draft',draft}` / message.draft | No dedicated draft frame. For draft_guest_reply, obtain the explicit planner `Plan.guestReply` from getAgentRun result; do not label any free-text answer a sendable draft. (c) let command streams end with a result/status even when no chat message is generated. |
| copilot command names | (a) all six UI command literals exist as AgentRunPurpose. Free text instead requires generated clientMessageId and POST message. (c) add idempotency key + AbortSignal/request identity to askCopilot interface/options. |
| `case.updated`, `rows.changed` | (a) tenant `change` frames with data.caseId emit scoped case.updated and rows.changed; no-case relevant changes invalidate rows. Full case DomainEventFrame can also invalidate workspace; do not cast it to the UI union. |
| `LiveState` | (a/c) local transport health only. Connected/replay caught up→live, transient failure→reconnecting, prolonged heartbeat loss/refetch failure→stale. Current live state returned by hook is not displayed in workspace, and frame indicator only renders in mock mode: expose it in API mode. |
| Feedback `kind` | (a) wrong_recommendation→wrong_action, missing_evidence→missing_context, wrong_fact→wrong_fact, wrong_tone→tone. |
| Feedback `shouldHave`, `why` | (a) correction, rationale. (c) rationale is required/nonempty in API; current optional Why form must require it and enforce max lengths. |
| Feedback `targetId` | (c) canonical requires `{kind,id}`. Null current UI target cannot identify a recommendation/run. Capture case_brief+caseId for a brief correction or actual run/approval/turn ID; extend UI Feedback target shape. Include caseId; optionally runId/originalRecommendation. Do not substitute random/current message ID. |
| Actor `id`, `name`, `initials` | (a) `Me.actor` must be staff, id=staffId; canonical Actor does not contain displayName. Safe fallback name=staffId and derived initials, as existing login does. (b) add `displayName?: string` to Me for a friendlier identity. |
| Actor missing tenant/scopes/runtime | (c) retain full Me as authenticated session context in adapter/provider; reducing to Actor loses permissions/runtime needed for actions and badges. Never treat mock lead=true as API permissions. On sign-out/tenant switch dispose clients, streams and caches. |

### SSE model: required distinction

UI mock events are process-local invalidations, with neither durable cursor nor event metadata. Contract SSE is framed as `id: <StreamCursor>`, `event: <type>`, `data: <JSON envelope>`, with envelope `id,eventId,type,resource,action,occurredAt,data`. Frame eventId equals cursor id; a nested domain event's eventId is its domain event ID. Firehose outer type is `change`, and resource/action derive from data.eventType. Do not confuse those two IDs or treat firehose as the full domain event stream.

SSE keepalive is a comment `: ping` every 15 seconds. Reconnect uses Last-Event-ID (or initial `?cursor=`), replay does not repeat actions. POSTs return 202 acknowledgements with replay cursor/run identity: this is acceptance, not execution success. `run.failed` must surface an error; `run.completed` must terminate command progress even without `copilot.message`; `action.proposed` triggers workspace/approval refresh, not an automatic approval. `unsupportedClaims` must be shown flagged, not dropped by the adapter.

## 5. Concrete one-agent implementation plan

Estimate: **4–5 focused working days for one frontend agent**, after agreed additive projections/query support and usable v1 endpoints exist. Without those backend prerequisites, the same agent can build and test a contract-faithful transport/adapter and explicit unavailable states, but cannot honestly finish live behavior. W0/W0b reports describe many 501 route stubs; this review does not assert they have since been implemented.

### Files and sequence

1. **Contract decision checkpoint (half day).** Confirm the optional additions above with contract/backend owner; regenerate OpenAPI and contract tests in that owner's branch. Minimum helpful additions are workspace operationsRow/allowedCommands, approval allowedDecisions/editableFields. Either add optional list facets/query support or remove unsupported UI sorts/filters/counts. Keep priorities, AI/waiting enums and nullability canonical. No new planner or policy logic in browser.
2. **Transport and mappers (one day).** Add `apps/web/src/staff/api/{client.ts,http.ts,mappers.ts,query.ts,sse.ts}`; export `createApiClient(options): StaffWorkspaceClient` from api/client.ts. Options include baseUrl, injectable fetch/clock/retry hooks and session invalidation callback. `http.ts` handles credentials, headers, response schema validation, ETag storage and Problem mapping. `mappers.ts`: `mapMe`, `mapOperationsRow`, `mapWorkspace`, `mapEvidenceItem`, `mapSourceRecord`, `mapApprovalCard`, `mapActionView`, `mapTimelineItem`, `mapTurn`, `mapFeedbackRequest`; `query.ts`: `toOperationsParams`. Import canonical types/schemas from `@arbio-station/contracts`. Do not import API server/tickets loaders or fixture data.
3. **Client integration and necessary UI fixes (one day).** Update `staff/client.ts` factory (mock only when explicitly requested; never fallback from failed API), `types.ts` for canonical/null/target/citation/action fields and typed command/ask options. Update `StaffApp.tsx` to use full authenticated Me/runtime and clean disposal while retaining login/TOTP/tools. Update `OperationsSheet`, query/toolbar/chips for IDs, optional counters, enum/null support and loading. Update `useWorkspace`, `WorkspaceHeader`, `CaseWorkspace`, `timeline/ApprovalCard`, `evidence/SourceViewer`, `evidence/citations`, `copilot/{CopilotPanel,CorrectStation}` for the mismatches above. Remove or defer unsupported controls visibly; do not ship hardcoded permitted actions.
4. **Mutations and streams (one day).** Implement `decide` with typed full tool input and required human explanations; case commands with If-Match; targeted takeover; feedback target/rationale. Implement accepted-message/run→AsyncIterable bridge with run correlation, abort and terminal/error completion. Implement one shared ref-counted tenant subscription behind subscribe(); coalesce invalidations so a burst causes one refresh. First subscriber starts stream, last closes it; unsubscribe removes both event and live listeners. Dispose entirely on auth change.
5. **Verification and review (half–one day).** Add `staff/api/{http,mappers,query,sse,client}.test.ts` (or equivalent consolidated files) and mounted lifecycle regressions for the specific races. Run web typecheck/test/build on combined W0b+UI candidate. Exercise mock demo and an API-backed case in browser, including narrow tabs and keyboard access. Report backend unavailable/501 honestly rather than auto-switching to mocks.

### Transport/error contract

Use fetch with `credentials:'include'`, Accept application/json (or text/event-stream), JSON Content-Type for writes, URL-encode all path IDs and use URLSearchParams (repeat array keys). Single-resource success is unwrapped; list success remains canonical envelope until mapped. Validate boundary payloads with canonical schemas to catch drift. Store ETags per authenticated tenant/case; send the exact supplied ETag for case commands. A 412 refreshes authoritative data and asks the user to reconsider; never silently retries a changed consequential action. Approval responses distinguish decision authorization and action execution state.

Map RFC9457 `ProblemDetails` to UI Problem directly: type/title/status/detail; extend UI Problem optionally with requestId, instance, errors, retryAfterSeconds, operationId so support/retry behavior survives. Prefer HTTP status as transport truth, reject malformed success as a protocol problem. Network failures become a local status=0 problem, not fake 200. Handle 401 by invalidating session, 403 by preserving denial, 404 exact-ID missing state, 409 by refreshing/stale-decision message, 412 concurrency conflict, 422 validation/key-reuse with visible details, 429 Retry-After/backoff, and 501 “API not implemented”. Never log request bodies, guest-link tokens or source content. `CorrectStation` currently checks Error instanceof rather than Problem; update it to show Problem.title/detail consistently.

For writes keep `{operation,resource,payloadFingerprint,key}` together. Preserve the same key and unchanged payload through a timeout/503 retry; changed payload is a new intent/key. For copilot generate stable clientMessageId plus Idempotency-Key before POST, retain them across ambiguous failures, and do not repost on SSE reconnect. Avoid automatic mutation retries except narrowly controlled retries of identical intent. If using a multi-request Pause+Claim workflow, use separate stable keys and expose partial completion; do not call it atomic Take over.

### SSE subscribe/reconnect implementation

Use fetch-based streaming for consistent credentials, AbortSignal, status handling and explicit Last-Event-ID. Parse UTF-8 incrementally, LF/CRLF, multi-line data, blank-frame boundaries, comment heartbeats and optional retry hints. Validate frame JSON against the appropriate union and its metadata consistency. Track opaque cursor per stream URL/auth scope, not globally across tenant/case/run streams. Dedupe frame IDs with a bounded cache; dedupe copilot text by run/turn/seq and final messages by turn ID/revision. Never numerically compare opaque cursors.

After POST acceptance connect with returned cursor so pre-connection output is replayed. Resume with last successfully processed cursor, not last received bytes. Use bounded exponential backoff with jitter and AbortController; stop on auth denial/unsubscribe; honor rate limits. Mark reconnecting immediately on loss and stale after a configurable heartbeat deadline (e.g. 45 seconds with 15-second pings). On reconnect, refetch authoritative rows/workspace even if replay succeeded, then mark live. If cursor is invalid/expired, clear it, refetch, establish a fresh stream, and invalidate/refetch again to cover the snapshot/subscription gap. Bound buffers and surface protocol/finalization errors rather than hanging forever. A draft command run may finish without a final chat turn; return an explicit run result and optional Plan.guestReply, not an invented saved message.

### Acceptance evidence for the wiring agent

- Map nullable/missing stay, brief, score, confidence, source timestamps and all canonical enum values; unknown AI state cannot appear “done”. No access secrets in fixture or built staff dependencies.
- Test query encoding, optional counters, repeat filters and two-page timeline/evidence/copilot merge without duplicates.
- Test approve→authorized/executing→receipt separately; denial/expiry/rejection reason/typed modify/412; changed payload uses a different key, transport retry the same key.
- Test A→B while A fetch, decision and stream are outstanding; old work cannot alter B or clear B pending state. Auth/tenant change clears streams/caches.
- Test SSE chunk boundaries, CRLF, comments, replay duplicates, run.failed, run.completed without message, final replacing deltas, unsupported claims, abort and reconnect/cursor recovery.
- Browser: query/selection/scroll restoration, clickable keyboard case links, dialogs/focus, narrow tabs, live→reconnecting→stale recovery, explicit 501, login/TOTP and retained guest-link/demo tools.
- Same canonical case visible to staff and the other channels requires an implemented backend; simulated UI receipts are not evidence of that end-to-end result.
