VERDICT: CHANGES REQUIRED

# R-W3a-cases: review of `rb/w3a-cases` (`f765b94..436b840`)

Reviewer: Devin (Claude Opus 5.5). Read-only review: no source edits, no commits. Worktree `D:\Arbio-Station\.wt\w3a-cases`, HEAD `436b840`, working tree clean.
Commits reviewed: `227b604 feat(tickets): problem-aware operations aggregate…` and `436b840 feat(api): case, correlation, verification and policy services…` (52 files, +3918/−270).

## Summary

The core objectives are met and tested.
- **S1 dishwasher + oven:** the category join, the conversation join and `?? open[0]` are gone from the legacy `Station`, `CaseService.attach` and `openTicketFor`.
- **S1 "wifi is back":** an unnamed state-changing intent now fails with `UNKNOWN_TICKET` in legacy, and returns `clarificationRequired` in the new `CorrelationService`.
- **Bot fix confirmation:** `guestReportsFixed` and `guestAnswers` refuse to let a bot emit `FixConfirmed`. In the new model, an `agent` actor cannot record a resolution.
- **Resolution:** it is only reachable through `verifying` plus a Resolution for every active problem (`assertSnapshot`).
- **Concurrency (CAS):** `UPDATE … WHERE version = ifMatch` inside the same transaction that writes history, the outbox and problem membership. This is correct under Postgres READ COMMITTED: the second writer re-evaluates the predicate and gets 0 rows, so it receives `precondition_failed`. New-case races are covered by `onConflictDoNothing` on the primary key.
- **Guest projection:** `guestCaseOf` uses closed templates only. No leaks found.
- **Scope:** respected. No route, contract or OpenAPI files were touched.

**Why the verdict is CHANGES REQUIRED:**
- The new writer silently corrupts numeric provider refs and tool inputs (B-2).
- The branch cannot pass a frozen-lockfile install (B-1).
- Approvals have a dead-end expiry path (M-1).
- Two real regressions on the live legacy and voice path are not disclosed in the builder's report (M-2, M-3).

Everything else can be follow-up work.

## Findings

| # | Severity | file:line | Issue | Suggested fix |
|---|---|---|---|---|
| B-1 | blocker (merge gate) | `packages/tickets/package.json:29`; `pnpm-lock.yaml` (unchanged) | The new alias dependency `@arbio-station/contracts-core: workspace:@arbio-station/contracts@*` is not in the lockfile. `pnpm install --frozen-lockfile` fails with `ERR_PNPM_OUTDATED_LOCKFILE … 1 dependencies were added: @arbio-station/contracts-core` (reproduced below). Any CI install with the default `CI=true` breaks. The branch also adds a workspace cycle, contracts(dev)→tickets→contracts, which pnpm warns about. | Regenerate `pnpm-lock.yaml` in this branch, or have the manager do it in the merge commit. Remove the cycle: move contracts' legacy-compat tests off the `tickets` devDependency, as the builder already suggests. |
| B-2 | blocker | `apps/api/src/cases/service.ts:256-275` (`clean`) | `redactText` runs on every string value whose key does not end in `Id/Ids/At/Key`. That includes `proof.receipt.providerRef`, `action.input.*`, `receipt.result.*` and fingerprint labels. Any standalone 4–6 digit value becomes `[code]`. Verified: `providerRef "48213" -> "[code]"`, `postalCode "10115" -> "[code]"`, `roomNumber "1204" -> "[code]"`. The result is stored in immutable, hash-chained history, and the corrupted `input` is what the worker would execute. A receipt with a numeric provider ref can no longer be reconciled with the provider (A-011). | Redact only known free-text fields: note text, `HumanAssertion.statement`, transition `reason`, titles/summaries and `inputPreview`. Never redact structured tool input or receipt fields. Keep the credential-key rejection. Add a test that a numeric `providerRef` and numeric tool input round-trip unchanged. |
| M-1 | major | `packages/tickets/src/operations/model.ts:513-516`; `apps/api/src/cases/service.ts:218` | Every approval card gets a hard-coded 1 h expiry. Once it expires, `decide_approval` rejects all decisions, including `reject` and `take_over`. No command moves the action `awaiting_approval → cancelled`, even though the contract allows it, and `authorize_action` cannot re-request approval. The action is stranded and `pendingApprovals` stays above 0 forever, so overnight approvals will all die. | Add an `expire_approval` command (worker or scheduler) that marks the card expired and cancels the action. Allow `reject`/`take_over` after expiry. Make expiry policy-driven (from `ACTION_POLICY` or the tool definition) rather than a constant. |
| M-2 | major (live regression, undisclosed) | `apps/api/src/station/station.ts:873-878`; voice `apps/voice/apps/server/src/arbio/bridge.ts:221-236` | Removing the conversation join in `#openOrUpdate` means every extraction opens a new case. The voice bridge re-extracts the same conversation and sends a new `extractionId` whenever category, priority or title changes (e.g. urgency P2→P0, as in `arbio.test.ts:87`). One live call about one heater now creates several duplicate cases, and the urgency bump does not escalate the original case. Wrong merges were the S1 defect, so duplicates are the safer failure, but this cost is not in the report. | Prefer the voice payload's stable per-problem key (`payload.idempotencyKey`, already embedded in the `extractionId`) as an explicit identity, like a detector `dedupeKey`. Otherwise document this as a known regression and route voice through `CorrelationService` before demoing. |
| M-3 | major (integration, undisclosed) | `packages/tickets/src/agent/intents.ts:721-727, 794-796`; voice `apps/voice/apps/server/src/v2t.ts:2775` | The voice bridge never sends `ticketId`. After this branch, every voice `guest_reports_fixed`, `guest_reports_still_broken`, `guest_confirms_move` and `guest_declines_move` intent is rejected with `UNKNOWN_TICKET`. The call is fire-and-forget and only logs a warning. Reopening a case via voice ("still broken") stops working end to end, and voice tests stay green because they use a fake fetch. The brief mandates the clarification behaviour, but the report does not flag the voice impact. | The report should list this as a W2/voice dependency: voice must carry the case/problem id from the intake result or `guestStatus`, or ask the guest. Track it in the merge notes. |
| m-1 | minor | `packages/tickets/src/operations/model.ts:614-631` | `confirm_action` with a receipt is not tied to the execution. The receipt's `adapterId`/`adapterMode` are not compared to the `start_action` attempt, and nothing links the receipt to `lastExecutionId` or the idempotency key. Any `actions:operate` principal (worker, job_runner) can confirm with an arbitrary completed receipt. | Require `receipt.adapterId === attempt.adapterId`, matching mode, and an execution id or idempotency key echo once W3b defines it. |
| m-2 | minor | `apps/api/src/verification/service.ts:47`; `model.ts:357-370, 373` | Verification is gated on the case-level `verifying` state. In a multi-problem case, a fix reported for problem A lets the guest or staff "verify" problem B, which never had a fix reported. `report_fix` only records `problem.updated{changed:['fix_reported']}`; no per-problem flag is checked. | Track a per-problem `fixReportedAt` (or status) and require it for `guest_confirmation`. |
| m-3 | minor | `apps/api/src/cases/service.ts:196-203` | Approval-card `impact` is invented: always `guestFacing: true, reversible: false, risk: 'high'`, even for a message. The report says no fabricated data goes into cards, but this is fabricated. It also lacks the evidence ids the brief asks for (`evidence: []`). | Derive impact from the tool definition (`sideEffect`, capability) and policy, or use `null`/unknown until W4 supplies it. |
| m-4 | minor | `packages/tickets/src/operations/model.ts:537-551` | Under `finops_and_senior`, the first vote emits `approval.decided{outcome:'approved'}` while the card is still pending. Consumers keyed on `approval.decided` will misread it. A FinOps-team senior only ever counts as `finops`. | Emit a distinct partial-vote event (or `outcome:'pending'`). Let one person satisfy only one slot, but choose the slot that is still missing. |
| m-5 | minor | `apps/api/src/correlation/service.ts:79-89, 177-179` | `sameProblemFingerprint` applies the 12 h window to active problems too. An open dishwasher problem first observed yesterday never matches today's report, so a duplicate problem is created. Exact normalized symptom-string equality has the same effect. | Apply the window only to recently closed problems. Treat an active problem with the same object and location as a candidate, and ask for clarification if the symptom differs. |
| m-6 | minor | `apps/api/src/cases/service.ts:412-416` | `execute()` returns the staff `Case` and raw domain events to a guest actor (`verify_problem`). The report documents that routes must not forward this, but it is a footgun on the guest-leak axis. | When `ctx.actor.kind === 'guest'`, return `guestCaseOf(c)` and no events. |
| m-7 | minor | `apps/api/src/cases/schema.ts:26-29, 74-77` vs `migrations/0031_cases.sql:10-12, 17, 37, 19-24` | Drizzle schema and SQL have drifted. `case_snapshots_property_idx`, `case_snapshots_building_idx`, both foreign keys, the CHECK constraints and the append-only trigger exist only in SQL. A drizzle-kit generate in W1 would try to drop or miss them. The trigger also does not block `TRUNCATE`. The migration is module-local, numbered `0031` while the journal is at `0000-0003`, and not applied at startup (documented). | Declare indexes and FKs in `schema.ts`. Add `BEFORE TRUNCATE … FOR EACH STATEMENT`. W1 assigns the final journal number and registers the migration. |
| m-8 | minor | `apps/api/src/station/station.ts:982`; `packages/tickets/src/core/decide-actions.ts:407-431` | `#afterWrite` is now an empty no-op that is still awaited, and `#occupancyRefs` is partly dead. A relocation confirmed with real proof (a typed staff assertion) no longer produces an occupancy change, while extensions/late checkout still emit `ReservationChangeRecorded`. This is asymmetric. | Restore occupancy conversion only from `ActionExecutionConfirmed` with proof, or remove the dead members and document the gap. |
| m-9 | minor | `packages/tickets/src/agent/intents.ts:794` | `intentFactCommands` compares `intent.ticketId` with the root ticket id. Station resolves the ticket through `rootTicketOf`, so an intent that names a subticket id is rejected and the whole intake fails. | Compare against `rootTicketOf(...)` (root or any subticket of it). |
| m-10 | minor | `apps/api/src/cases/service.ts:615-637`; `correlation/service.ts:258` | `problems(ctx, null)` performs an unbounded tenant-wide scan for elevated staff, workers and agents. `linkIncidentCase` loads every tenant problem just to check that one case exists. | Add a `caseExists`/`problemsOfCase` port and a limit. |
| m-11 | minor | `packages/tickets/src/operations/legacy.ts:78` | The upcast snapshot keeps `version: old.version`, but `case_history` and `verifyHistory` expect seq to start at 1. If an upcast snapshot is ever persisted, history verification fails and the next seq is `old.version+1`. | Document upcast as read-only, or persist a synthetic `case.migrated` genesis event. |
| n-1 | nit | `packages/tickets/src/core/evolve.ts:91-94` vs `operations/legacy.ts:14-18` | The `problemId` derivation is duplicated, and the lowercase-only regex is lossy (uppercase or punctuation-only id differences collide). | Reuse `legacyProblemId`; hash the id instead of stripping characters. |
| n-2 | nit | `packages/tickets/RULES.md:165`, `CONTRACT.md:253` | Docs still say "a lead promotes an action type". The package `CLAUDE.md` requires RULES.md rows for changed rules: learning can no longer widen authority, and a bot fix is reported but never confirmed. | Update both docs. |
| n-3 | nit | `apps/api/src/correlation/service.ts:120-127` | A clarification result returns `decision: 'related'` with `reasonCode: 'distinct_problem'`. A consumer that ignores `clarificationRequired` would act on "related". | Add a `clarify` decision, or make `decision` nullable when clarification is required. |
| n-4 | nit | `apps/api/test/review-fixes.test.ts`, `apps/api/test/demo.test.ts` (three `120_000` limits) | Timeout increase from 20 s to 120 s. **Justified:** in isolation on my machine "S02 23:47" took **18.8 s**, right at the old limit, and assertions are unchanged. The slowdown is plausibly the extra distinct cases being replayed by legacy O(all events) `list()` (S1 #15). 60 s would be enough. | Optional: 60 s. |
| n-5 | nit | builder report §"Commit limitation" | The report says the changes are uncommitted, but the branch contains both commits (made by the manager). | Refresh the report. |

### Test expectation changes: each one checked

- `intents.test.ts`, `policy.test.ts`, `approved-by.test.ts`, `backup-code.test.ts`, `case-lifecycle`, `detectors`, `subticket-lifecycle`, `s01/s05/s08/s12`: the only change is adding typed `executionProof` and switching bot→system for receipt-carrying execution. **Justified** by A-008 / ADR 0003. No assertion was weakened; `policy.test.ts` now asserts the denial (`receipt_not_completed`).
- `learning.test.ts`: promotion now produces an audited denial, and replayed learning cannot loosen a tier. **Justified** by A-023.
- `review-fixes.test.ts` S02: the expectation went from 1 ticket to 2 (battery finding plus lockout). **Justified:** the old merge was a category join (S1 #4). The test also asserts distinct `problemId`s and that the lockout stays urgent. The move test now asserts that approval alone produces no execution and no occupancy change. **Justified** by S1 #2/#3.
- `demo.test.ts`: reset now compares exact bootstrap ids instead of a count. This is stronger, not weaker.
- `s06.mapping.ts` / `s06.test.ts`: the cleaning conflict is now a separate cleaning-readiness case rather than attached through `?? open[0]`. **Justified** by the brief. However, the `berger@…` snapshots now silently substitute the readiness case (`readinessCase() ?? get(bergerId)`). The guest-honesty and privacy assertions therefore no longer cover Berger's own early-check-in case. That is acceptable but worth knowing.
- No `skip`/`only`/`todo` was added (checked the diff).

### Brief coverage

| Brief item | Status |
|---|---|
| 1. Problem entity, contract state machine, `nextEvent` invariant, A-008 events, no bot confirmation, legacy upcast | done |
| 2. `CorrelationService` | done, with m-5 and n-3 caveats |
| 3. `CaseService` (CAS, projections, read model, migration) | done; migration not wired into the startup migrator (documented) |
| 4. Verifiers | done, with m-2 caveat |
| 5. Policy (`authorize`, `scopesFor`, cards) | done, with M-1 and m-3 caveats |
| 6. S1 regression tests (two problems, wifi does not touch the oven, bot cannot confirm, no `resolved` without `verifying`) | done; tests in `apps/api/test/cases/legacy-regression.test.ts` and `service.test.ts` |

- **Security:** no secrets, no spawn/shell, no CI permission changes, no PII in logs. Aikido gate `Q-W3a-cases.md` passed, with only pre-existing lockfile advisories.

## Verification evidence

Install. The frozen install fails; this reproduces B-1. It was run with `CI=true`. Note that it removed `node_modules`, which I restored with `pnpm install --lockfile=false`, the builder's method. The lockfile was not written.
```
 WARN  There are cyclic workspace dependencies: …\packages\contracts, …\packages\tickets
 ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with <ROOT>\packages\tickets\package.json
  * 1 dependencies were added: @arbio-station/contracts-core@workspace:@arbio-station/contracts@*
```

Full `pnpm verify` (Node 22.23.2, pnpm 10.30.3): **EXIT=0**
```
packages/contracts test:  Test Files  4 passed (4)   Tests  47 passed (47)
packages/tickets test:    Test Files  38 passed (38) Tests  276 passed (276)
packages/api-client test: Test Files  1 passed (1)   Tests  5 passed (5)
apps/api test:            Test Files  24 passed (24) Tests  173 passed (173)  Duration 205.06s
apps/web test:            Test Files  22 passed (22) Tests  125 passed (125)
apps/voice test:          Test Files  47 passed (47) Tests  453 passed (453)
```

Targeted run (`vitest run test/review-fixes.test.ts test/demo.test.ts test/cases --reporter=verbose`): 4 files, 31 tests passed. Selected timings:
```
✓ legacy-regression > S1 probe: dishwasher and oven stay separate; unnamed wifi confirmation cannot confirm the oven or gas case 544ms
✓ service > uses stream versions across independent writers and atomically appends only the winner 107ms
✓ review-fixes > S02 23:47: the urgent lockout stays separate from the proactive battery finding 18838ms
✓ demo > advance plays situations.json up to the given time; every change reaches /stream 7110ms
```

B-2 reproduction (the same key test and `redactText` that `clean()` uses):
```
providerRef "48213" -> "[code]"
postalCode "10115" -> "[code]"
roomNumber "1204" -> "[code]"
observedFrom "2026-11-28T09:00:00.000Z" -> "2026-11-28T09:00:00.000Z"
toUnitId "unt-1234567" -> "unt-1234567"
```

`git status --short` was empty before and after the review.

## Required before merge
1. **B-1:** regenerate the lockfile (in this branch or the merge commit); ideally break the contracts↔tickets cycle.
2. **B-2:** limit `clean()` to free-text fields and add a round-trip test for numeric receipt and input values.
3. **M-1:** add an approval expiry/cancel path (an `expire_approval` command, and allow `reject`/`take_over` after expiry), or explicitly defer it with a tracked item before `/v1` approval routes are wired.
4. **M-2 / M-3:** amend the builder report with the voice and legacy impact and open W2/voice follow-ups. A code change is optional if the manager accepts duplicates and dead voice intents until correlation is wired.
