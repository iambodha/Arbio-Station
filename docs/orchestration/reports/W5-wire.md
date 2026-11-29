# W5-wire ? staff workspace API adapter

Result: implemented the `/v1` transport and staff adapter in `rb/w5-wire`. Web typecheck, tests and build, and contracts check pass. No push or branch change. **Edit-only: Git cannot create the worktree index lock in this sandbox, so no commits were created.**

## Files and behavior

- `apps/web/src/staff/api/http.ts`: `Http.request`, `Http.check`, `operation`, `pathFor`. Method/path come from `OPERATIONS`; encoded path parameters, JSON writes, cookie credentials, required validated Idempotency-Key, exact cached If-Match, canonical success validation, RFC9457 error parsing, request ID/details/errors/retry metadata, HTTP status as truth, 401 invalidation, explicit 501 title, network/protocol errors. No automatic mutation retries. Session disposal aborts outstanding requests.
- `api/query.ts`: `toOperationsParams` maps view/search/order/cursor/sorts and repeated canonical filters. Properties use IDs. Legacy fixture enums cannot silently become API filters.
- `api/map.ts`: pure identity, row, workspace, evidence, source, timeline, approval, turn, copilot and feedback mappings. Canonical IDs survive unchanged; priorities/AI/waiting states remain distinguishable; unavailable confidence/channel/time/brief/counters are not fabricated. A workspace without operationsRow displays unknown AI state (except explicit paused mode). Missing command/decision projections grant no controls. Secret evidence/source responses fail closed. Source provenance/redactions/freshness survive. Approval state and action lifecycle remain distinct; actual proof/failure is used for outcome text, and receipt adapter mode overrides deployment mode for approval badges.
- `api/sse.ts`: fetch streaming (rather than native EventSource, to support explicit headers/status handling), incremental UTF-8 and CR/LF/CRLF framing, multiline data/comments/retry hints, canonical envelope validation, bounded frame/replay buffers, opaque cursor dedupe, Last-Event-ID reconnect, cursor expiry recovery with invalidation, bounded backoff, heartbeat timeout and live/reconnecting/stale callbacks. Cursor advances after the consumer processes a frame.
- `api/client.ts`: `createApiClient` implements every StaffWorkspaceClient method plus optional targeted `takeOverApproval`, `subscribeCase`, and `dispose`. Workspace evidence/timeline/copilot previews follow bounded pages and merge by stable IDs. Case commands require a supplied workspace ETag. 409/412 invalidates authoritative case data without retrying the action. One shared ref-counted staff firehose coalesces invalidations; separate case streams validate DomainEventFrame. Final subscriber removal aborts the stream. Both event and live/problem callbacks are removed. Terminal stream 501 reports an explicit problem to the UI.
- Copilot POST acknowledgements establish run/cursor identity; reconnect only reopens GET streams. Deltas are run/turn/sequence correlated and deduplicated; final turns replace partial text and preserve citations, unsupported claims, and proposed action IDs. Failed runs reject. Completed runs can return a status without inventing a final chat answer. Drafts come only from getAgentRun's explicit Plan.guestReply. Streams support AbortSignal and a configurable overall response deadline; accepted runs can still be processing after a timeout.
- `staff/client.ts`: real client unless `VITE_STAFF_MOCK=1`, with configured `VITE_API_URL`/existing API_URL default. No fallback to fixtures on API failure. `resetClient` disposes state on sign-out/session invalidation.

## Additive contract changes (S7 class b)

1. `packages/contracts/src/projections/staff.ts`: optional OperationsRow `escalationReason` and `channel`; optional CaseWorkspace `operationsRow` and `allowedCommands`; optional ApprovalCard `allowedDecisions` and `editableFields`.
2. Same file: added `confidence`, `property`, `title` to OperationsSort to retain the human table's sorting controls.
3. `packages/contracts/src/api/operations.ts`: optional repeated `propertyIds`, `assigneeIds`, `aiState` for listCases. Validation rejects mixing singular/plural property or assignee equivalents.
4. `packages/contracts/src/api/pages.ts`: optional OperationsRowPage meta `total` and partial `viewCounts`, documented as counts under current non-view filters. No invented counters when omitted.
5. Regenerated `docs/api/openapi.yaml`. Existing required response fields remain required; new projection fields are optional. Backends must implement the new query behavior before those controls work end to end. Conditional S7 suggestions for separate refs, ETA, display names, and ordered plan steps were unnecessary: IDs/unknown ETA/staff ID/structured canonical plan are displayed honestly instead.

## Required UI/type adjustments (S7 class c)

- `types.ts`, `ui/chips.tsx`: canonical enum compatibility and nullable values; retained legacy mock literals for simulation compatibility. Full Me is retained on Actor.session and the session provider.
- `StaffApp.tsx`: use adapter Me/runtime; retain login/TOTP/MFA setup and existing guest-link/demo tools; canonical MFA setup problem mapping; disposal on sign-out/auth change; visible API and stream 501 errors; live indicator in real mode.
- `operations/{query.ts,SheetToolbar.tsx,OperationsSheet.tsx}`: all four canonical priorities; property IDs; optional counters; unknown channel/confidence; explicit load errors and repeated-cursor/page bound protection. Query helpers preserve subtype inference for fixture callers.
- `case-workspace/useWorkspace.ts`: generation fences for mutations and copilot; abort old streams on case change/unmount; capture initiating refresh; serialize case mutations; changed decision/command payloads use new retry identities. An unchanged failed intent reuses its key. Copilot retry identity includes a stable canonical trn_ clientMessageId. Failed authoritative refresh marks local data stale.
- `WorkspaceHeader.tsx`: case state; Pause/Resume labels for case agent-mode commands; explicit assist/autonomous resume selection; escalation reason/detail form; overlapping commands disabled.
- `CaseWorkspace.tsx`: targeted approval takeover callback; pending guard across cards; real structured planner output/action states instead of fabricated ordered steps; unknown/paused handling, live status, and section instead of nested main. API card takeover is offered with authorized rejection capability; the API remains the authority for the takeover decision.
- `timeline/ApprovalCard.tsx`: required edit/rejection note, action preview/required approver/impact/action state, and full-input preservation. Existing string/select fields can be edited; unsupported typed editors are suppressed rather than coercing dates/money/numbers. The client also accepts a complete typed `input` for future tool-aware editors.
- `timeline/CaseBrief.tsx`: missing brief generation time/confidence.
- `evidence/{EvidencePanel.tsx,SourceViewer.tsx,citations.tsx}`: canonical evidence-ID citations; rank/time/nullable score support; plain source content, restricted visibility, provenance/version/hash/freshness/redaction display, and explicit load errors.
- `copilot/{CopilotPanel.tsx,CorrectStation.tsx}`: stable step IDs, flagged unsupported claims, structured citations/proposals, explicit assist resume permission, required targeted feedback/rationale/length limits, payload-dependent feedback keys, Problem display.
- **Mock behavior remains unchanged.** `mock/client.ts` and `mock/fixtures.ts` only redirect type imports to added `mock/types.ts`, preserving the original nonnullable fixture contract and existing mock tests. No fixture data or mutation implementation was rewritten.
- Existing CopilotPanel test updated for the explicit permitted assist-resume control. Existing Timeline test no longer forces noon UTC, which could be a different Berlin calendar day after midnight.

## Evidence

Runtime: Node v22.23.2, pnpm 10.30.3; Node 24 target emits engine warnings and was not tested.

Commands were invoked separately (not as extra arguments to one script):

```text
corepack pnpm --filter @arbio-station/web typecheck     EXIT 0
corepack pnpm --filter @arbio-station/web test          EXIT 0
  Test Files 34 passed (34)
  Tests 209 passed (209)
corepack pnpm --filter @arbio-station/web build         EXIT 0
  built successfully; existing >500 kB bundle warning
corepack pnpm --filter @arbio-station/contracts check   EXIT 0
  typecheck + browser typecheck + Biome passed
  Test Files 6 passed (6)
  Tests 60 passed (60)
git diff --check                                      EXIT 0
```

New tests: `api/{map,client,sse}.test.ts`, with schema-validated synthetic fixtures in `api/fixtures.test-support.ts`. They cover method/path/credentials/headers/body, request mapping for all client methods, exact ETag and 412 no-retry behavior, required reject/modify reasons, typed-value preservation, feedback, two-page evidence/timeline/copilot dedupe, optional counts/query validation, malformed response/401/501, disposal abort, authoritative copilot finals/citations/flags, command completion without a message, run failure, explicit draft retrieval, parser chunk boundaries/CRLF/comments, replay dedupe/resume cursor, expired cursors, stale heartbeat, shared refcounts, case domain events, and stream 501 problems. Native EventSource is intentionally not used or mocked.

Logs in this worktree: `reports/W5-web-{typecheck,test,build}.log`, `reports/W5-contracts-check.log`, `reports/W5-commit-contracts.log`.

Tooling-only workarounds (not product changes): COREPACK_HOME points to the authorized orchestration cache. `reports/bin/pnpm.cmd` lets nested contracts scripts find pnpm. Managed Windows `os.userInfo()` fails with uv_os_get_passwd ENOMEM; local `reports/tsx-sandbox.cjs` supplies a fallback only for tooling via NODE_OPTIONS so OpenAPI generation can run. Do not include these temporary helpers/logs in product commits.

## Boundaries and remaining integration verification

- No deployed API, live SSE server, browser walkthrough, or mounted React lifecycle test was exercised. Passing mocked transport and SSR tests does not establish end-to-end backend behavior or manual accessibility. Case-generation fences were implemented but their mounted A-to-B race scenarios still need a browser/DOM test environment.
- API stubs intentionally surface 501; no fallback or simulated success. List query additions need matching backend support. Absent optional policy projections leave actions hidden.
- The existing sheet still eagerly aggregates pages (now bounded/protected), uses the human's content-visibility layout, and derives property/person filter choices from loaded rows. This is not measured virtualization, server facets, or exact scroll restoration. Workspace histories also eagerly follow bounded pages rather than adding a new load-more layout.
- The existing form only has safe string/select editing against preserved complete typed tool input. Generic money/datetime editing is deferred until actual tool schemas/editor semantics are available; no offset-dropping or currency-unit guess is sent. Existing mock datetime editing stays available in mock mode.
- Copilot citation-validation metadata received on this client is retained across refetches, but plain persisted ConversationTurn history cannot recover that metadata after a fresh login/reload without a richer backend projection.
- This work does not remove the pre-existing guest data-pack dependency or prove a production bundle privacy audit. Mock mode remains an explicit build flag, not an authorization boundary.

## Commit status / manager groups

Both `git add` and `git commit` failed before a hook could run:

```text
fatal: Unable to create 'D:/Arbio-Station/integration/.git/worktrees/w5-wire/index.lock': Permission denied
```

No permission escalation, hook bypass, push, or branch switch was attempted. Proposed manager commit groups:

1. Optional staff contract/query/page additions + regenerated OpenAPI.
2. API transport/mappers/client/stream implementation + necessary human UI/type changes + synthetic tests; mock changes are type-only.
3. This report (`reports/W5-wire.md`). Exclude temporary `.log`, `reports/bin`, and tooling fallback files.

End each commit message with `Co-Authored-By: Codex W5-wire (via Arbio orchestrator)`.
