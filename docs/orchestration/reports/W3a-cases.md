# W3a — Operations core

Agent: W3a-Codex. Worktree `D:\Arbio-Station\.wt\w3a-cases`, branch `rb/w3a-cases`.

## Delivery and integration status

Implemented the framework-independent operations domain and services, with a hardened legacy entry point. No routes, HTTP shell, v1 router, or API test helpers were edited. Nothing was pushed. `pnpm verify` passed; Git staging was denied by the sandbox, so changes remain uncommitted for the manager.

**This is a service-layer delivery, not a claim that the running legacy HTTP application has already migrated to the new aggregate.** New `/v1` routes still need wiring after Express lands. Legacy `Station` retains its existing ticket schema/process manager and local orchestration lock; its unsafe correlation, bot confirmation, synthetic execution, and execution-to-occupancy paths have been removed or blocked. The new case service has no process-local serialization lock.

## Files and public interfaces

### Domain (`packages/tickets`)

- `src/operations/model.ts`: `OperationsCommandSchema`, `OperationsSnapshotSchema`, `OperationsEventSchema`, `decideCase`, `evolveCase`, `replayCase`, `assertSnapshot`, `OperationsError`. Uses the canonical contract `canTransition`, `canTransitionAction`, case/action/entity/event schemas. Every nonterminal snapshot requires `nextEvent`; waiting requires a party; needs-human requires escalation; executing requires an active action. Resolution requires verifying and resolved outcomes for every active problem. One case can contain several distinct Problem entities.
- Canonical event envelope plus private validated after-image is the storage/replay record. Public events use the contract catalogue; private after-images never go into guest projections. This trades storage size for straightforward deterministic replay and fast snapshots.
- `src/operations/legacy.ts`: `upcastLegacyCase` replays the old schema first and applies `mapLegacyStatus`/`legacyActionState`. Historical closed cases get an explicit documented legacy `human_override` Resolution; receipt-less historical system actions become `unknown`. UUID transport session identifiers are preserved in their old streams, not misrepresented as canonical Conversation IDs.
- `src/domain/case.ts`, `src/core/evolve.ts`: legacy cases now have a distinct, deterministic `problemId`; historical streams need no rewrite. Legacy receipt proof is kept when available.
- Fresh legacy execution uses `ActionAuthorized`, `ActionExecutionStarted`, `ActionExecutionConfirmed` with `ExecutionProof`. `ActionExecuted` remains accepted **for replay only**. Unproven system execution and bot-supplied receipts are denied. Explicit authenticated staff assertions remain possible. The secure server-side access reveal is represented by `AccessCodeReleased`, not a fabricated delivery receipt.
- `src/core/decide.ts`: a bot's fixed claim emits `FixReported` and enters verification-compatible legacy `fix_reported`; it cannot emit `FixConfirmed`. Bot move answers cannot confirm a fix.
- `src/agent/intents.ts`: removed latest-open-case selection; state-changing fixed/broken/move intents must name the target. The fact-command mapper independently checks the explicit target.
- `src/service/case-service.ts`: removed reservation/category/`open[0]` attachment fallbacks; detector identity keys are retained. The compatibility process manager consumes proven confirmation events.
- `src/agent/learning.ts`: learning promotions are denied and audited even for leads; replayed learning versions can tighten, never widen, the current authority tier. `NEVER_AUTO_ACTION_TYPES` is exported for the API policy engine.
- `src/core/redact.ts`: typed assertion prose is filtered; raw provider receipt result bodies are excluded from legacy searchable snapshots.

### Case service (`apps/api/src/cases`)

Public entry point: `index.ts`.

`new CaseService({db, now?, eventId?, tool?, policyFacts?, redact?, onEvents?})`:

- `execute(ctx, caseId, command, {ifMatch})` — validates scopes, tenant/guest/team authority, wraps the pure decider, performs compare-and-swap against the persisted stream version, then commits snapshot, unique problem membership/read model, immutable events, and durable work in one transaction. Stale writers receive `OperationsError('precondition_failed')`. Result includes canonical case, `eventIds`, and public events.
- `verify_problem` invokes the verifier inside the writer. A supplied `record_resolution` is rejected at runtime, even if a caller bypasses TypeScript. Action authorization recomputes policy from the trusted registered tool; callers cannot supply their own policy decision.
- `operationsRows(ctx, query)` — SQL filters for needs-me/AI-managing/waiting/SLA risk/needs-human/recently-resolved, property/building/team/type, priority/SLA/updated/created sorts, stable keyset cursors bound to tenant/principal/query, limit 1–200. No event replays for queue reads.
- `snapshot`, `workspace`, `timeline` — snapshot reads and bounded timeline paging; contract-shaped workspace. Missing context/history/planner enrichments are explicitly empty/null, not invented.
- `problems(ctx, reservationId)` — indexed tenant/reservation read port for correlation, with guest reservation and staff team checks.
- `guestCase(ctx, caseId)` and pure `guestCaseOf(case)` — reservation-bound, closed template projection. No case titles/free prose, notes, vendor details, staff names, reasoning, or tool inputs leak into the guest projection.
- `verifyHistory(ctx, caseId)` checks contiguous positions and the immutable per-case hash chain.
- `dispatchWork(ctx, enqueueInSameTransaction, limit)` — worker-only `FOR UPDATE SKIP LOCKED` outbox handoff. Callback inserts W3b's durable job in the same transaction; failure rolls back the dispatch. Workers must respect the recorded case version, especially for superseded follow-ups.

**Migration number: `0031`.** File: `apps/api/src/cases/migrations/0031_cases.sql`; tables declared in `apps/api/src/cases/schema.ts`:

- `case_snapshots` — tenant/case primary key, version, aggregate snapshot and queue columns/indexes.
- `case_problems` — tenant/problem primary key enforces one owning case; indexed reservation read model.
- `case_history` — tenant/case/sequence primary key, canonical event + private after-image, previous/current hash, UPDATE/DELETE rejection trigger.
- `case_work_outbox` — durable next-event, action execution, and reconciliation handoffs. A superseding command cancels pending prior next-event entries. Authorized actions enqueue work; unknown outcomes enqueue reconciliation. No adapter is called in a request.

### Correlation (`apps/api/src/correlation`)

`CorrelationService(repository, now?, id?).correlate(ctx, signal)` accepts the validated `InterpretedProblemSignal` / `CorrelationSignalSchema` W2 port. Its fingerprint uses concrete object/ref/label, location/room, normalized symptom, and a 12-hour observation interval. Category never establishes identity. Multiple matches, missing identity, unnamed state-changing input, and conflicting explicit references return `clarificationRequired: true` with no selected problem/case.

Returns explicit `new_problem | same_problem | related` and `LinkExplanation`. A shared building-system reference can relate a distinct problem to one incident. `linkIncidentCase` and `unlinkIncidentCase` validate actor/explanation and pass the full link/unlink reason to the repository audit port. The repository dependency is explicit and deterministic fakes are used in tests; no paid provider is called.

### Verification (`apps/api/src/verification`)

`VerificationService(now?, id?).verify(ctx, snapshot, problemId, claim)` returns a canonical Resolution. It accepts the verified guest of that named problem, an authenticated typed staff override, or a stored confirmed/completed repair receipt whose tool matches `REPAIR_VERIFIERS` for the problem category. Heating has an explicit repair allowlist. Messages, work-order creation, accepted receipts, another problem's receipt, and bot claims do not establish repair. Safety requires an on-site staff assertion. Results are persisted only through the case writer.

### Policy (`apps/api/src/policy`)

- `authorize(ctx, {tool,input,case,facts?}, now?)` uses `TOOL_CATALOGUE` → legacy `ACTION_POLICY`, compensation tiers, owner consent, trusted region/duty facts, registered tool scopes/input schema, case mode, and safety. It can only tighten the registered/catalogue tier. Decisions record `ruleId` and `policyVersion: operations@1`; the case writer persists `policy.evaluated`, including denials.
- `scopesFor(actor)` is an explicit staff-role/service/system/external/guest matrix over the contract catalogue. Voice receives conversation/intake scopes, not operational mutation authority. The current catalogue contains 52 scopes (the brief says 56); no invented scope names were added.
- `approvalCard` builds the contract card with action, impact, policy reason, evidence, alternatives, cost, expiry. Case snapshots persist cards. Approval/reject/take-over are audited; expired or unauthorized decisions are rejected. FinOps + senior needs two distinct authenticated votes. Human-only actions cannot start in a worker; staff may provide a typed manual assertion after approval.

### Legacy migration (`apps/api/src/station`)

- `station.ts`: legacy extraction without a structured problem identity opens separately; no title/category/conversation join. Removed `#autoExecute` and `#executedOccupancyChanges`. Approval alone never claims a side effect or invents PMS occupancy.
- `demo.ts` and `packages/tickets/src/demo/script.ts`: demo backup-access turns explicitly reference the extraction that opened their lockout problem; the harness resolves that exact scripted identity. Unmapped demo events do not pick an arbitrary reservation case.
- `projector.ts`: validates serialized snapshots at its JSON boundary after typed receipt introduction.

## Test expectation migrations (none skipped or weakened)

| Test files | Why the expectations/fixtures changed |
| --- | --- |
| `packages/tickets/test/agent/intents.test.ts` | State-changing intents now explicitly name their case. Bot fixed reports expect an unconfirmed `fix_reported`, not guest confirmation. |
| `test/approved-by.test.ts` | Workers carry deterministic simulated receipts; assertions cover proposed authorization/start/confirmation lifecycle and preserved approving-human attribution. Bots no longer fabricate execution. |
| `test/policy.test.ts` | A bot may propose safe-auto, but cannot claim a completed effect. Successful staff actions explicitly provide typed manual proof. Existing denial gates remain tested. |
| `test/agent/learning.test.ts` | Lead-requested authority expansion is now an audited denial. Replayed learning cannot lower an approval tier. |
| `test/backup-code.test.ts` | Secure release remains resource-id-only and once-only; it no longer expects `ActionExecuted`. |
| `test/case-lifecycle.test.ts`, `test/detectors.test.ts`, `test/subticket-lifecycle.test.ts` | Successful manually mapped effects explicitly supply typed evidence. Existing close blockers, cleaning replans and unblocking assertions are preserved. |
| `test/scenarios/s01.mapping.ts`, `s05.test.ts`, `s06.mapping.ts`, `s06.test.ts`, `s08.test.ts`, `s12.test.ts` | Hand-mapped staff effects have explicit assertions, worker effects have simulated receipts. S06 cleaning readiness is a separate cleaning problem rather than being silently folded into an early-check-in request; honest ready-time and privacy assertions are preserved on that problem. |
| `apps/api/test/review-fixes.test.ts` | Battery finding and lockout stay separate without a fingerprint; backup intents name the exact scripted lockout; approval without a provider receipt leaves a move approved and creates no occupancy fact. |
| `apps/api/test/demo.test.ts` | Reset restores the exact bootstrap IDs, not the number of cases after additional distinct problems arrived. Audit-chain and version reset checks remain. |

New tests:

- `packages/tickets/test/operations.test.ts`: all ten legacy status mappings, distinct problem identity, legacy closed override, unproven old system effects → unknown, proof-required fresh execution. 11 tests.
- `apps/api/test/cases/service.test.ts`: real PGlite CAS races between independent writers, atomic rollback, restart/snapshot reads, cursor binding, canonical projections, tenant/reservation/team boundaries, bot verification refusal, verified resolution, incomplete/irrelevant receipt rejection, approval/expiry, durable one-time outbox handoff, multiple problems, credential filtering, SQL unique membership, correlation and policy regressions.
- `apps/api/test/cases/legacy-regression.test.ts`: actual `Station` + PGlite + real data pack reproduces S1's dishwasher/oven/WiFi probe; distinct cases/problems, unnamed “wifi is back” rejected, no changed cases or synthetic confirmed effects.

## Validation

Three scripted demo advances exceeded their existing 20-second test timeout under concurrent machine load (observed 25.7/41.6 seconds in `review-fixes.test.ts`, 21.2 seconds in `demo.test.ts`). Their individual limits are now 120 seconds; assertions are unchanged. This is separate from the already-existing 120-second database hook timeout.

Final `pnpm verify`: **PASS, exit code 0** on Node 22.23.2 / pnpm 10.30.3. This includes script syntax checks, every workspace build, typechecks, lint, and all tests:

| Workspace | Test files | Tests |
| --- | ---: | ---: |
| contracts | 4 | 47 |
| tickets | 38 | 276 |
| API | 24 | 173 |
| api-client | 1 | 5 |
| web | 22 | 125 |
| voice | 47 | 453 |
| **Total** | **136** | **1,079** |

API output: `Test Files 24 passed (24)`, `Tests 173 passed (173)`; duration 289.42 seconds under shared machine load. Voice output: `47 passed`, `453 passed`. The existing 265 ticket tests remain enabled, plus 11 new replay tests. The API adds 14 service tests and one actual Station probe.

Additional checks: `pnpm --filter @arbio-station/contracts check` passed (47 tests); `pnpm --filter @arbio-station/tickets check` passed (276 tests); `git diff --check` passed. Protected-route/helper/contract/OpenAPI/lockfile diffs are empty. No tests make a paid LLM/provider call. Automatic approval review blocked deleting temporary tooling, so it was safely retained under ignored `node_modules/.cache-w3a-verification/`. The successful full verification log is `node_modules/.cache-w3a-verification/verify-pass.log`; the root source diff contains no temporary cache files.

## Contract/dependency changes

No canonical contract schema or OpenAPI change. Tickets adds a workspace alias dependency:

`@arbio-station/contracts-core: workspace:@arbio-station/contracts@*`

This resolves the **same canonical contracts package**, without copying it. The alias is needed because both existing voice TypeScript and web/Vite configurations remap `@arbio-station/contracts` to voice's legacy contracts. A subpath was insufficient because Vite's legacy alias also matches subpaths. The alias permits existing voice/web builds without editing their owned files.

Dependency installation used `pnpm install --lockfile=false --ignore-scripts`; the root lockfile was deliberately not edited outside ownership.

## Requests / known integration gaps

1. **W1/integration:** register migration `0031_cases.sql` in the central migration journal and include its schema exports. Service tests explicitly apply it after `createTestDatabase`; production startup does not discover this module-local migration automatically.
2. **W-tooling/integration:** regenerate `pnpm-lock.yaml` for the tickets workspace alias before a frozen install. The canonical contracts package already has a tickets dev dependency, so pnpm reports a workspace dependency cycle. Tickets resolves canonical source schemas via its `source` condition, so its compilation does not require contracts declarations to have been emitted first. Consider moving the legacy contract-compatibility tests' tickets dependency out of that package to remove the cycle.
3. **W1:** adapt shared event/firehose/audit readers to canonical events. New operations are currently in immutable, hash-chained `case_history`, not the legacy global event-store schema, which only parses legacy tickets/learning/station events. `onEvents(tx,ctx,records)` is an explicit same-transaction integration seam. Do not silently drop canonical events from shared audit/SSE.
4. **W3b:** consume `dispatchWork` in the same transaction as durable job enqueue. Respect versioned follow-ups and action idempotency keys; unknown outcomes schedule reconciliation, not blind retries. Register completed-repair tools matching the verifier allowlists (or coordinate their names). Starting an unknown/failed action again is intentionally blocked until an explicit reconciliation/retry command is integrated with W3b's attempt model.
5. **W1/W2:** wire `CorrelationRepository` to `CaseService.problems` plus the persisted incident store. `saveIncident` must audit both link/unlink explanation and implement concurrency; the service accepts that port but does not implement W1's incident database adapter. Same-problem matching is conservative normalized fingerprint matching; semantic normalization belongs to W2's interpretation port. Concurrent new-problem allocation should be serialized/idempotent in intake/correlation persistence.
6. **W-express/W5/W6:** wire `/v1` routes to the service after the Express migration. Guest endpoints must return `guestCase`/`guestCaseOf`, never the staff `execute` result or workspace. Integrate context/stay/history/agent/incident enrichments into workspace; their slots currently return empty/null. No fabricated evidence is supplied to approval cards.
7. **W1/security:** supply the live-source known-secret/PII `redact` callback. Current protection rejects structured credential fields and redacts email/phone/numeric codes in free text; arbitrary previously unknown nonnumeric secrets/names still require source-aware filtering before case persistence.
8. **Follow-up operations migration:** legacy HTTP endpoints still expose compatibility statuses and their old process manager. The modern aggregate is strict; the legacy core remains replay-compatible rather than having every old status event rewritten. Full legacy Station retirement, real adapter execution, incident projection synchronization, problem moves/splits, approval input modification/re-evaluation, and attaching real evidence to cards require coordinated follow-up wiring. Approve/reject/take-over are supported now.

No secrets or data-pack files were printed or changed. No protected route files were changed.

## Commit limitation

`git add packages/tickets` failed with:

```
fatal: Unable to create 'D:/Arbio-Station/integration/.git/worktrees/w3a-cases/index.lock': Permission denied
```

Per the brief's sandbox rule, changes are left in the worktree for the manager to commit. No attempt was made to bypass the denied index write. No branch was changed and nothing was pushed.

Suggested commit split: ticket domain/replay/legacy test migration, then API services/read models/legacy Station hardening. Required footer for either commit: `Co-Authored-By: W3a-Codex (via Arbio orchestrator)`.

## S1 defect disposition

| S1 defects | Disposition |
| --- | --- |
| 1–5 | New lifecycle/proof gates and strict verifier; legacy synthetic auto-execution/occupancy conversion removed. Legacy message/close flows remain compatibility-only until v1 wiring. |
| 6–9 | Unsafe extraction/category/conversation joins and arbitrary open-ticket selection removed; unnamed state changes require clarification; bot confirmations blocked. Real S1 probe is checked. |
| 10 | New shared-system incident correlation explains links/unlinks. Legacy explicit building escalation still has its compatibility tree behavior; migrate its callers to CorrelationService. |
| 11 | W2 planner ownership; this change supplies the interpretation port, not an LLM. |
| 12–15 | New aggregate uses SQL CAS, indexed snapshots/problems, durable transactional work. Legacy orchestration lock, job-plan cache, dedupe maps and full-stream list replays are not the new production service and still need retirement/wiring with W3b/W1. |
| 16 | Durable outbox handoff is available; W3b must schedule detector producers/workers. |
| 17–18 | Every new table/query is tenant-scoped; role-to-scope matrix and service checks implemented. Credential construction and legacy HTTP middleware are owned elsewhere. |
| 19–20 | Token revocation and browser data-pack removal are platform/W6 work; no edits outside ownership. |
| 21 | Structured credential rejection/prose filtering plus explicit source-aware redaction port; live-source callback remains required. |
| 22–23 | Conversation/evidence storage and provenance enrichment are W1/W4 integrations; empty workspace slots are explicit. |
| 24 | Strict canonical state/verifier domain built; historical compatibility events remain replayable. |
| 25 | Existing hook timeout retained; three long demo tests now have explicit 120-second test limits. |
| 26–27 | api-client regeneration and unused personal-data table disposition are W-tooling/W1 requests, outside assigned folders. |
