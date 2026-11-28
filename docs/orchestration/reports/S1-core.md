# S1 — Survey: backend core (apps/api, packages/tickets, packages/api-client)

Agent: S1 (Devin). Worktree `D:\Arbio-Station\.wt\survey-core`, detached at `origin/integration` **c3401bf**.
Read-only: no source edits and no commits. `git status` is clean. Paths below are relative to the repo root unless they are absolute.

---

## 0. TL;DR for the manager

1. **The backend core is solid infrastructure with a weak intelligence boundary.** We have a Hono API with Better Auth (TOTP 2FA is mandatory), guest JWTs, HMAC intake, SSE, Drizzle on Postgres/PGlite, and a **hash-chained, append-only event store**. On top of that, `packages/tickets` is a pure, deterministic, well-tested event-sourced case core (47 commands, ~55 event types). **Keep both.**
2. **There is no LLM anywhere in the backend.** The only planner that runs is the deterministic `rules@1` (`packages/tickets/src/agent/rule-planner.ts`). The LLM slot is a comment. `guardPlanner` exists but production never uses it. All LLM work (Gemini triage, extraction, correlation, KB loop) happens in `apps/voice/packages/*`, outside the core.
3. **`ActionExecuted` is a bare internal assertion.** Its payload is `{actionId, result: string|null}`. No adapter exists, no receipt is kept, and `apps/api/src/integrations/` doesn't exist. `safe_auto` actions are "executed" by `system` the moment they are proposed. I reproduced this: `send_guest_message` → `ActionExecuted by system`, no message sent, not even a `GuestNotified` event. Executed `relocate_guest` and `extend_stay` actions are then written back as **occupancy facts** (A-008, A-011, I-011).
4. **Dedupe merges distinct problems** at three layers: same reservation + same coarse category; "any open ticket of the reservation"; and intents without `ticketId` routed to "the most recent open ticket". **Reproduced:** a voice "wifi is back" **confirmed the fix on a separate "Oven still cold, smells of gas" case**, while the WiFi case stayed open. This works because `GuestReportsFixed` is allowed for `bot` and emits `FixConfirmed{by:'guest'}`, which contradicts CONTRACT.md §4 (A-014, A-015, A-021).
5. **Nothing is durable or multi-instance safe beyond the event log.** These all live only in process memory: the write lock, the job plan, the replay cache, rate limits, the SSE bus, the detector scan position, and the dedupe maps. Jobs created by `create_job` and by cleaning re-plans are **lost on restart**. Detectors run **only in demo mode** (A-009, A-013, A-017, A-018).
6. **The historical dataset never reaches Postgres.** It is read from JSON into memory three separate times: tickets loader, voice loader, and the **web bundle, which ships reservations, smart-lock codes and knowledge to browsers** (D-001/2, G-004). No conversations/messages/evidence/resolutions tables exist, and there is no tenant ID anywhere (D-003, D-005, D-006, SEC-001).
7. **`origin/ticket-system` (a42e680) is fully obsolete.** It is already in integration as **a272335**. `git merge-tree origin/integration origin/ticket-system` produces a tree **identical** to integration's (`0477a65…`). Do not merge it. Archive it.

---

## 1. Build and test evidence (run locally, Node 22.23.2, pnpm 10.30.3; engines asks for Node 24)

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | OK. Side effect: the root `prepare` script ran `git config core.hooksPath .githooks`. It was already set to that value, so nothing changed. |
| `pnpm --filter @arbio-station/tickets test` | **37 files, 265 tests passed** (12 s) |
| `pnpm --filter @arbio-station/api-client test` | **1 file, 5 tests passed** |
| `pnpm --filter @arbio-station/api test` (default) | 10 files failed with `HookTimeoutError: Hook timed out in 10000ms` in `beforeAll(createTestApp/createStationApp)`. **These are environmental**: PGlite startup is slow under parallel load from other agents. |
| `vitest run --hookTimeout=120000 --testTimeout=60000 --maxWorkers=2` (apps/api) | **21 files, 151 tests passed** (158 s) |
| `pnpm -r --filter tickets/api-client/api typecheck` | clean |

Recommendation: raise `hookTimeout` in `apps/api/vitest.config.ts`, or share one PGlite per worker. As it stands, CI on a loaded box will flake.

### Defect reproduction probe (throwaway; not in the repo)

The probe is `C:\Users\soman\AppData\Local\Temp\s1-probe\probe.mts`. Run it with `pnpm exec tsx --conditions=source <path>` from `apps/api`. It drives the real `Station` on in-memory PGlite with the real data pack and reservation `rsv-3eeb36b503f1`. Output:

```
dishwasher -> cas-000000000001 | oven -> cas-000000000001 | merged: true
title now: "Oven does not heat" | factsHistory: 2          # dishwasher problem overwritten ("latest fact wins")
wifi -> cas-000000000002
guest_reports_fixed ("wifi is back") -> cas-000000000001 (wifi case is cas-000000000002)
ProposeAction send_guest_message -> PolicyEvaluated,ActionProposed
ProposeAction create_job -> PolicyEvaluated,ActionProposed
 ActionExecuted {"actionId":"act-000000000001","result":null} by system   # send_guest_message: nothing was sent
 ActionExecuted {"actionId":"act-000000000002","result":null} by system   # create_job: in-memory job plan only
 GuestNotified events: 0
  cas-000000000001 "Oven still cold, smells of gas" equipment resolved_pending_guest_notice fix: {...,"confirmedBy":"guest"}
  cas-000000000002 "WiFi down" internet open
  cas-1 FixConfirmed source= bot actor= bipo {"by":"guest",...}
```

---

## 2. Inventory

### 2.1 `apps/api` (Hono, `src/` ≈ 4.3k LOC)

| Area | Files | Notes |
|---|---|---|
| Entry / runtime | `src/index.ts`, `src/bootstrap.ts`, `src/app.ts`, `src/env.ts`, `src/paths.ts` | Aikido Zen loads first. `createRuntime` opens the DB, loads the data pack (`bootstrap.ts:33`) and builds the `StationHolder`. A 60 s `setInterval` runs `station.tick()` outside demo mode (`index.ts:53-64`). **No detector sweep is scheduled outside demo.** Env is Zod-parsed, secrets must be distinct and ≥32 bytes, production requires `DATABASE_URL`, `ALLOWED_ORIGINS` and HTTPS. |
| Middleware order | `app.ts:170-186` | request id/log → security headers → no-store → origin allowlist + CORS → body limit → rate limits (memory) → Zen |
| Staff auth | `src/auth/better-auth.ts`, `auth/staff.ts`, `auth/routes.ts`, `auth/totp.ts`, `auth/provision.ts` | Better Auth email+password plus **mandatory TOTP**. Only 6 Better Auth endpoints are reachable; the rest answer 404. `requireStaff` maps the session to `StaffActor{staffId, team, roles[lead/senior], sessionId, mfaVerified:true}`. Accounts are seeded only (no sign-up). |
| Guest auth | `auth/guest-token.ts` | HS256 JWT (jose). `sub=reservationId`, `scope:'guest'`, random `jti` used as sessionId. Valid until check-out + 24 h. Voice tokens: TTL 1 h, refused earlier than 1 day before arrival. `isRevoked` hook exists but **nothing wires it**. **No tenant claim, no fine-grained scopes** (G-002, SEC-001/002). |
| HMAC intake | `security/hmac.ts` | `x-arbio-timestamp` + `x-arbio-signature: sha256=HMAC(secret, ts + "." + rawBody)`. ±300 s window, constant-time compare, **in-memory replay cache** (`hmac.ts:27-38`). |
| Other security | `security/{origin,headers,body-limit,client-ip,rate-limit,zen}.ts`, `logging/redact.ts` | Rate limiter is in memory only. |
| SSE | `stream/bus.ts`, `stream/routes.ts` | Staff only. Notices are id-only (`{streamId, seq, type, occurredAt}`), published after projection. In-process `EventBus`. **No guest/voice stream** (V-011, G-006). |
| DB | `db/client.ts`, `db/schema.ts`, `drizzle/0000-0003*.sql` | postgres.js (TLS) or PGlite (in-memory or dir). Migrations are committed; `0001_events_append_only.sql` adds an append-only trigger and GRANTs. |
| Event store | `store/postgres-event-store.ts`, `store/hash-chain.ts`, `store/canonical-json.ts` | Implements the tickets `EventStore` port. Every append takes `pg_advisory_xact_lock(0x41524249)` (`:147`). Optimistic concurrency per stream; Zod validation on append and on load. **One global sha256 chain.** Typed views: case streams, `policy` (learning), `station`. `verifyChain` is exposed at `/audit/chain`. |
| Projections | `station/projector.ts`, `db/read-models.ts` | `ticket_tree`, `team_queue`, `approvals_waiting`, `building_view`, `audit_trail`, `projection_checkpoints` |
| Station (orchestrator) | `station/station.ts` (1214 LOC), `holder.ts`, `runtime.ts`, `errors.ts` | The application layer. Covers intake, planning, recording proposals, auto-execution, occupancy overlay, decisions, learning and projection, all under one **in-process lock** (`#serial`, `station.ts:819-823`). |
| Demo | `station/demo.ts`, `station/demo-routes.ts` | With `DEMO_MODE=true`: a separate in-memory PGlite, a `SimulatedClock` at `2026-11-28T09:00Z`, a bootstrap from `DEMO_BOOTSTRAP`, and `/demo/advance` plays `situations.json` through the real intake path, ticking every 30 min. |
| Personal data | `db/personal-data.ts`, table `personal_data` | **Unused**: nothing imports `personal-data.ts`. |
| Integrations folder | — | **Does not exist.** No PMS, lock, SMS, maintenance or payment adapter of any kind. |

**Schema tables** (`db/schema.ts`): `events`, `personal_data`, `ticket_tree`, `team_queue`, `approvals_waiting`, `building_view`, `audit_trail`, `intake_log` (kinds: guest_case, intent, external_event, occupancy_change, job_change, detector, guest_token), `projection_checkpoints`, and Better Auth's `auth_user` (team/role/senior/staffId), `auth_session` (mfa_verified), `auth_account`, `auth_verification`, `auth_two_factor`.
**Missing:** tenant_id (everywhere), reservations, properties, guests, conversations, messages, contacts/vendors, repairs, devices, evidence, historical_resolutions, feedback, jobs/outbox.

#### Every route (method + path)

| Auth | Method | Path | Handler |
|---|---|---|---|
| public | GET | `/health` | `app.ts:189` (`{status, demoMode}`) |
| public, rate-limited | POST | `/auth/sign-in/email` | `auth/routes.ts:11-18` |
| | POST | `/auth/sign-out` | 〃 |
| | GET | `/auth/get-session` | 〃 |
| | POST | `/auth/two-factor/enable` | 〃 |
| | POST | `/auth/two-factor/get-totp-uri` | 〃 |
| | POST | `/auth/two-factor/verify-totp` | 〃 (all other `/auth/*` → 404) |
| staff (2FA) | GET | `/me` | `app.ts:195` |
| staff (GC team or lead) | POST | `/guest-links` | `app.ts:200-218` (audited `GuestLinkIssued`) |
| staff | GET | `/stream` | SSE `stream/routes.ts` |
| staff | GET | `/audit/chain[?position&hash]` | `audit/routes.ts:36` |
| staff | GET | `/audit/tickets/:ticketId` | `audit/routes.ts:46` (any staff, any ticket) |
| staff | GET | `/audit/buildings/:buildingId` | `audit/routes.ts:58` |
| staff (self, or lead/senior) | GET | `/audit/people/:staffId` | `audit/routes.ts:70` |
| staff | GET | `/inbox` | decision cards (`station/routes.ts:114`) |
| staff | POST | `/decisions` | one or a batch, 200/207/422 (`:119`) |
| staff | GET | `/queue` | team queue (`:127`) |
| staff | GET | `/approvals` | waiting-for-approval (`:133`) |
| staff (lead) | GET | `/learning` | `:156` |
| staff (lead) | POST | `/learning/rules/:id/approve` | `:168` |
| staff (lead) | POST | `/learning/rules/:id/reject` | `:178` |
| staff (lead) | POST | `/learning/autonomy/:id/dismiss` | `:188` |
| staff (lead) | POST | `/learning/promote` | `:198` (action type → safe_auto) |
| staff | GET | `/tickets/:id` | full snapshot + children (`:206`) (any staff, any ticket) |
| staff | POST | `/tickets/:id/claim` | `:254` |
| staff | POST | `/tickets/:id/release` | `:263` |
| staff | POST | `/tickets/:id/handover` | `:273` |
| staff | POST | `/tickets/:id/accept` | `:285` |
| staff | POST | `/tickets/:id/decline` | `:294` |
| staff | POST | `/tickets/:id/actions/:actionId/execute` | `:305-317` (free-text `result`) |
| staff | POST | `/tickets/:id/escalate` | building incident (`:318`) |
| staff | GET | `/buildings` | `:325` |
| staff | GET | `/buildings/:id` | `:328` |
| HMAC | POST | `/intake/guest-token` | `app.ts:249-286` (voice-verified guest token, intake_log receipt) |
| HMAC | POST | `/intake/guest-case` | `station/routes.ts:66` (idempotent per extractionId) |
| HMAC | POST | `/intake/intent` | `:69` (per intentId) |
| HMAC | POST | `/intake/external-event` | `:72` (per eventId) |
| guest JWT | GET | `/guest/status` | `station/guest-routes.ts:36` |
| guest JWT | POST | `/guest/intents` | `:41` |
| guest JWT | POST | `/guest/backup-code` | `:72` (the only response that carries a code) |
| staff (lead), DEMO_MODE | POST | `/demo/reset` | `station/demo-routes.ts:40` |
| staff (lead), DEMO_MODE | POST | `/demo/advance` | `:49` |

**Commands with no HTTP path.** The core defines 47 commands; staff can reach directly only claim/release/handover/accept/decline/execute/escalate. The rest go through cards (`runDecision` → Approve/Reject/steps). These commands are **unreachable from any client**:
- `ConfirmFix`, `CompleteSubticket`, `StartSubticket`, `BlockSubticket`, `CancelSubticket`
- `RequestOwnerConsent`, `RecordOwnerReply`, `OverrideOwnerConsent`
- `AddInternalNote`, `ChangeStatus`, `Cancel`, `Reopen`
- `Station.rescheduleJob` and `detectorSweep` (demo only)

In practice, a staff member cannot confirm a fix or complete work through the API. Cases close only through guest/bot "fixed" intents.

### 2.2 `packages/tickets` (pure TS, ≈ 15k LOC src; docs `README.md`, `CONTRACT.md`, `RULES.md`, `CLAUDE.md`)

| Dir | Contents |
|---|---|
| `src/domain/` | Zod schemas, with types via `z.infer`: `case.ts` (Case, Subticket, Action, …), `commands.ts` (47 commands), `events.ts` (case events), `learning.ts`, `station.ts` (station stream events), `agent.ts` (Proposal, DecisionCard, Decision), `intent.ts` (Intent, ExternalEventInput), `guest-case.ts`, `enums.ts` (teams, 18 categories, statuses, action types), `status.ts` (`STATUS_TRANSITIONS`, `closeBlockers`), `priority.ts` (OccupancyChange) |
| `src/core/` | Decider: `decide.ts` (dispatch, `ALLOWED_SOURCES` actor matrix `:73-123`, `redactCommand` `:170`), `decide-actions.ts` (propose/approve/execute/consent), `decide-tree.ts` (ownership/handover/incidents), `decide-access.ts` (backup code gate), `evolve.ts` / `replay`, `tick.ts` (SLA, guest-update, escalation, handover timers), `policy.ts` (tier/approver resolution), `sla.ts`, `availability.ts`, `shift.ts`, `tree.ts` (nextActor derivation), `redact.ts` |
| `src/config/` | Rules as data: `actions.ts` (`ACTION_POLICY` per action type: tier, approver, owner consent; `COMPENSATION_LADDER` 100/500/∞; `CODE_RELEASE_ACTIONS`), `teams.ts`, `staff.ts`, `index.ts` (SLA, budgets, shared building systems, thresholds) |
| `src/agent/` | `planner.ts` (Planner port + `validatePlannerOutput`), `rule-planner.ts` (**the only planner**), `guard.ts` (`guardPlanner`, **unused in prod**), `intents.ts` (`mapIntent`, `openTicketFor`, `intentFactCommands`), `repair-proposals.ts`, `proposal-kit.ts`, `cards.ts` (`buildDecisionCards`), `run-decision.ts`, `steps.ts` (proposal steps → commands), `learning.ts` + `learning-service.ts` (stats, rule/autonomy suggestions, `NEVER_AUTO_ACTION_TYPES`) |
| `src/service/` | `case-service.ts`: the application service and process manager (load → decide → append, incident ↔ child sync, cleaning-plan side effects, `openOrAttach`, `escalateToBuildingIncident`, `tickAll`). `event-store.ts` is the port plus `InMemoryEventStore`. |
| `src/detectors/` | `double-booking.ts`, `lock-battery.ts`, `out-of-order.ts`, `cleaning-conflict.ts`, `cleaner-day-off.ts`. Each returns a `ProposedCase` with a `dedupeKey`. |
| `src/incidents/` | `candidates.ts` (building scope, incident proposal; dedupeKey `building_incident:<bld>:<category>:<date>`) |
| `src/priority/` | `assess.ts` (building-aware priority with reasons/sources), `occupancy.ts` (overlay + re-assessment), `repair.ts`, `text.ts` |
| `src/jobs/` | `job-plan.ts` (`InMemoryJobPlan`), `cleaning-rules.ts`, `job.ts` |
| `src/guest-view/` | `project.ts` (`toGuestView`, templates only), `templates.ts` (en/de), `tips.ts` |
| `src/data/` | `schemas.ts` (Zod for every pack file), `in-memory.ts` (`createArbioDataSource`), `load.ts` (fs loader), `source.ts` (`ArbioDataSource` read-only port) |
| `src/relocation/`, `src/compensation/`, `src/buildings/` | replacement units, suggested compensation, building view |
| `src/demo/script.ts`, `src/simulation/harness.ts` | demo bootstrap and situation → intake map; scenario replay |
| `src/exports/{lane-a,lane-b,integration}.ts`, `src/index.ts` | public barrel |

Tests: 37 files, including 7 scenario replays (`test/scenarios/s01, s04-s02, s05, s06, s07, s08, s12`) with hand-written mappings.

### 2.3 `packages/api-client` (≈ 500 LOC)

- `createStaffClient` (cookie auth): health, auth.{signIn, verifyTotp, getSession, signOut}, me, inbox, decide, queue, ticket, claim, release, handover, accept, decline, escalate, buildings, building, guestLink, demo.{reset, advance}.
- `createGuestClient` (Bearer): status, intent, backupCode.
- `createIntakeClient` (HMAC): intent, guestCase, externalEvent, guestToken. It re-validates with the core's Zod schemas before sending.
- `sse.ts`: fetch-based `/stream` reader with reconnect. `hmac.ts`: `signIntake`. `http.ts`: `ApiClientError`.
- **Consumers:** `apps/web/src/staff/api.ts` (staff), `apps/web/src/clients/api/tickets.ts` + `screens/home/BackupCode.tsx` (guest), `apps/voice/apps/server/src/arbio/bridge.ts:177,194` (intake + guest status).
- **Contract drift / gaps:**
  - No methods for `/approvals`, `/learning/*`, `/tickets/:id/actions/:actionId/execute` or `/audit/*`.
  - `BackupCodes` types `lockId: string` and `validUntil: string`, but the server can return `null` and also returns `kind` (`station.ts:155-162`).
  - `guestToken()` cannot send the `conversationId` the server accepts.
  - Response bodies are hand-written interfaces, not schemas shared with the server (`ticket: Record<string, unknown>`).
- The web app imports the whole `@arbio-station/tickets` barrel into the browser and needs `apps/web/src/shims/node-fs-promises.ts` to stub `node:fs`.

---

## 3. Domain model as-is

- **Ticket tree:** `incident` (building scope, own stream) → live child `case`s (own streams, owned by Guest Communication) → `subticket`s (inside the parent's stream). `CaseService` keeps parent/child copies in sync (`SyncChildTicket` / `SyncParentTicket`, `case-service.ts:149-177`). `merged` is reserved for true duplicates.
- **Case** (`domain/case.ts`, CONTRACT §3) carries:
  - id/kind/title/category (18 coarse values)/priority/scope;
  - refs `{reservationIds[], unitIds[], buildingId, propertyId}` and `affectedReservations[]` (relation reporter/in_stay/arriving/double_booked);
  - ownership (owningTeam, assignee, pendingHandover, shiftEndPrompt, derived `nextActor`);
  - status/waitingOn/dueAt/expectedResolutionAt;
  - subtickets, actions, ownerConsents, internalNotes, proposals, decisions, guestNotices, externalReports, reservationChanges, linkedJobIds, warnings, escalations, `fix{reportedAt, reportedBy, confirmedAt, confirmedBy}`, `factsHistory`, `linkedConversationIds`, `origin{detector, dedupeKey}`, version.
  - **There is no `problem_id`.** One case equals one "problem" by convention only.
- **State machine** (`domain/status.ts:8-67`): `open → in_progress → awaiting_approval | waiting_on_guest | waiting_on_external → fix_reported → resolved_pending_guest_notice → closed`, plus terminal `cancelled`/`merged`; `closed → in_progress` (reopen). It is permissive: almost any non-terminal state can jump to `fix_reported` or `resolved_pending_guest_notice`. Close guard `closeBlockers` (`:97-123`): fix confirmed, reporter told after the fix, no open subtickets, children or pending actions.
- **Action lifecycle:** `proposed → approved → executed | rejected`. Tier (`safe_auto | one_tap | human_only`) and approver are computed by the core from `ACTION_POLICY`, the amount and duty roster. Owner consent applies over budget. Every policy decision is a `PolicyEvaluated` event, including denials.
- **Agent loop:** a trigger (intent / guest_case / external_event / occupancy_change / detector_sweep) goes to `Planner.plan` → `Proposal{steps, alternatives, reasons[sources], confidence}` → `RecordProposal` → `buildDecisionCards` (per viewer's team/role) → `POST /decisions` → `runDecision` → commands → `LearningService.ObserveDecision`.
- **Streams:** case streams (`cas-…`), `policy` (learning), `station` (GuestLinkIssued, GuestIntentReceived, OccupancyChangeRecorded, CleaningPlanChanged). All are in one global hash chain.
- **World state:** the read-only `ArbioDataSource` (JSON pack in memory), plus an `OccupancyChange[]` overlay (`applyOccupancyChanges`), plus `InMemoryJobPlan`.

---

## 4. Where intelligence lives today

| Concern | Location | Nature |
|---|---|---|
| Case planning (all triggers) | `packages/tickets/src/agent/rule-planner.ts` (`createRulePlanner`, id `rules@1`), wired at `apps/api/src/station/station.ts:266` | Deterministic rules. The only planner in production. Not wrapped by `guardPlanner`; it runs `validatePlannerOutput` itself (`:427`). |
| Intent → proposal / target ticket | `agent/intents.ts` (`mapIntent :~700-798`, `openTicketFor :80-97`) | Heuristic ticket selection |
| Repair / move / escalation | `agent/repair-proposals.ts`, `priority/assess.ts`, `relocation/replacement.ts`, `compensation/suggest.ts` | Rules with reasons/sources |
| Proactive detection | `detectors/*.ts`, called only from `planSweep` (`rule-planner.ts:374-402`) via `Station.detectorSweep()` | **Only triggered by the demo script** |
| Policy / authority | `config/actions.ts`, `core/policy.ts`, `core/decide-actions.ts`, `core/decide.ts:73-123` | Deterministic. Good separation of authority from proposals. |
| Learning | `agent/learning.ts`, `learning-service.ts` | Counters and suggestions. Promotion to `safe_auto` is lead-gated and excludes `NEVER_AUTO_ACTION_TYPES`. |
| Dedupe / correlation | `station.ts:877-899`, `case-service.ts:578-625`, `intents.ts:80-97`, `incidents/candidates.ts`, detector `dedupeKey`s | Coarse keys (see §5) |
| Context for planning | `PlannerInput` = all tickets + whole data pack + jobs + config (`planner.ts:27-36`) | No retrieval, no provenance store. Historical conversations are used only by `detectors/out-of-order.ts:36`; knowledge only by `detectors/lock-battery.ts:26`. |
| LLM usage | **None in api/tickets.** Gemini lives in `apps/voice/packages/triage/src/{system-one,extractor}.ts` (fast batch decisions, case synthesis, photo analysis). Voice-side correlation is in `apps/voice/packages/v2t-tickets/src/{correlator,service,kb-loop,store}.ts`. | A second, separate "intelligence" and ticket authority (V-001, A-001) |

---

## 5. Known defects (file:line → blueprint IDs)

| # | Defect | Where | Blueprint | Evidence |
|---|---|---|---|---|
| 1 | **`ActionExecuted` without an external receipt.** The payload is only `{actionId, result: string\|null}`. Execution happens entirely inside the decider. | `packages/tickets/src/domain/events.ts:223`; emitted at `core/decide-actions.ts:370` (`executeApproved`), `core/decide-access.ts:150` | A-008, A-007, A-010, A-011 | probe |
| 2 | **Auto-execution by `system`, with no adapter.** `safe_auto` actions run as soon as they are proposed. `one_tap` actions run once approved. `send_guest_message`, `share_self_help_tip`, `create_job`, `book_technician`, `relocate_guest`, `extend_stay`, `book_hotel`… all become "executed". | `apps/api/src/station/station.ts:1007-1024` (`#autoExecute`), called by `#afterWrite :1030-1040` after every write | A-008, A-009, I-011 | probe: `send_guest_message` → `ActionExecuted by system`, 0 `GuestNotified` |
| 3 | **Internal "executed" becomes world fact.** An executed `relocate_guest` is converted into an `OccupancyChangeRecorded` (relocation) and applied to the data overlay. An executed `approve_late_checkout`/`early_checkin`/`extend_stay` emits `ReservationChangeRecorded`, which re-plans cleaning jobs. All of this happens with no PMS confirmation. | `station.ts:1043-1099` (esp. `:1066-1086`); `decide-actions.ts:374-408`; `case-service.ts:192-225` | A-008, I-001, I-010 | code |
| 4 | **Human "execute" is an unstructured assertion**: free-text `result`, no receipt type, no attachment. | `station/routes.ts:305-317` | A-008 ("explicit human assertion" should be typed) | code |
| 5 | **"Guest notified" without delivery.** `guest_message` steps become `RecordGuestNotified{channel:'app'}`. Nothing is sent; the guest only sees it if they poll `/guest/status`. `GuestNotified` then calls `autoClose`. | `agent/steps.ts:93-107`; `core/decide.ts:764-779` | A-021, G-008, I-003 | code |
| 6 | **Category merge of distinct problems.** A new guest case joins any open non-building case of the same reservation with the same category. Categories are coarse (`equipment` covers dishwasher, oven, washing machine…). `UpdateFacts` then overwrites the title ("latest fact wins"). | `apps/api/src/station/station.ts:883-887` (`#openOrUpdate`); categories `domain/enums.ts:30-49` | **A-014, A-015** | probe: dishwasher and oven → one case, title "Oven does not heat" |
| 7 | **Detector/intent findings attach to *any* open case of the reservation**: `open.find(sameCategory) ?? open.find(ownCase) ?? open[0]`. | `packages/tickets/src/service/case-service.ts:596-597` (`openOrAttach`) | **A-014, A-015**, A-018 | code |
| 8 | **Intents without `ticketId` go to the "most recent open ticket"** of the reservation (reporter first, then `updatedAt`, then id), whatever the intent's subject. | `agent/intents.ts:80-97`, used at `:741-743` | **A-014, A-015**, V-003, V-009 | probe: "wifi is back" → oven case |
| 9 | **A bot can confirm a fix.** `GuestReportsFixed` is allowed for `bot` and emits `FixReported` + `FixConfirmed{by:'guest'}` → `resolved_pending_guest_notice`. This contradicts CONTRACT.md §4 ("a bot never confirms a fix alone") and the comment at `decide.ts:113`. Combined with #8, voice can resolve the wrong case, here a gas-smell case. | `core/decide.ts:110` (ALLOWED_SOURCES), `:781-799`; `agent/intents.ts:825-826` | **A-021**, A-012, V-008 | probe: `cas-1 FixConfirmed source=bot actor=bipo`, status `resolved_pending_guest_notice` |
| 10 | **Building-incident join by building + category**; the incident dedupeKey is per building/category/day. Two different shared-system failures of the same category in one building merge. | `case-service.ts:485-491`; `incidents/candidates.ts:172` | A-016, A-015 | code |
| 11 | **The rule planner is the primary intelligence; the LLM is a comment.** `guardPlanner` is never applied in production. | `agent/planner.ts:44-52`; `rule-planner.ts:28-35, 422-430`; `station.ts:266`; `agent/guard.ts:94` | A-001, A-002, A-003 | code |
| 12 | **Process-local coordination.** In memory only: the `#serial` write lock (`station.ts:819-823`), station version, occupancy refs, scan position, overlay (`:245-252`), replay cache (`security/hmac.ts:27-38`), rate limiter (`security/rate-limit.ts`), SSE bus (`stream/bus.ts`), demo exclusivity (`demo-routes.ts:31-38`). Two API instances would double-execute auto actions and fork the projections. | as listed | A-009, A-013 | code |
| 13 | **Job plan not durable.** `InMemoryJobPlan` is rebuilt from `pack.jobs()` and replays only `CleaningPlanChanged` reschedules (`station.ts:274-296`). Jobs from `create_job` (`case-service.ts:245`), departure-clean creation and cancellations from `planCleaningForReservationChange` (`case-service.ts:206-217, 273-295`) are **lost on restart**, while the case events still reference their jobIds. | `station.ts:265, 274-296`; `jobs/job-plan.ts:86-170` | A-009, A-017, I-005 | code |
| 14 | **Dedupe maps are dead code in the API.** `CaseService.#byExtraction` / `#byDedupeKey` are instance maps (`case-service.ts:79-80, 341, 359, 582, 599`), but `Station.#service()` builds a **new CaseService per call** (`station.ts:832-843`), so they are always empty. Idempotency actually relies on `intake_log` keys. | as listed | A-013 | code |
| 15 | **O(all events) per request.** `CaseService.list()` replays every stream from the DB (`case-service.ts:380-384`). `Station` calls `list()` many times per write (`#openOrUpdate`, `#record`, `#autoExecute`, `#project`, `decide` per card), and `guestStatus()` replays everything for one guest (`station.ts:326-354`). | as listed | O-*, S-001 (1,000+ rows) | code |
| 16 | **Detectors never run in production.** Only `index.ts:53-64` `tick()` is scheduled; `detectorSweep()` (`station.ts:543`) is invoked only from `station/demo.ts:54`. Detectors also have no event intake (device events go to `external-event` as notes). | as listed | A-018, I-008 | code |
| 17 | **No tenant isolation anywhere**: no `tenant_id` column, claim or request context. | `db/schema.ts` (all tables), `auth/guest-token.ts:76-81` | SEC-001, G-002 | code |
| 18 | **Coarse RBAC.** Any 2FA staff member can read any ticket's full snapshot and any ticket/building audit trail regardless of team (`station/routes.ts:206-219`, `audit/routes.ts:46-68`). Roles are only member/lead/senior plus team. The intake HMAC secret is a single shared key for voice, extraction and devices (`app.ts:159-163`). | as listed | SEC-002, SEC-008 | code |
| 19 | **Guest token revocation not wired**: the `isRevoked` hook is never supplied (`bootstrap.ts:54-58`). | `auth/guest-token.ts:46,138` | G-002, SEC-002 | code |
| 20 | **Internal dataset in the web bundle.** `apps/web/src/domain/data.ts:1-5` imports `reservations.json`, `smart_locks.json` (70 access codes), `knowledge.json`, `properties.json` and `units.json` (wifi passwords), plus invented codes at `:57-63`. | as listed | **G-004**, SEC-005 | code |
| 21 | **Redaction is pack-specific.** `core/redact.ts:6-19` strips names of reservations *in the pack* and secrets *in the pack* by exact match, plus regexes for email, phone and 4-6 digit codes. Real PMS data and unknown names will pass through into immutable events. | `core/redact.ts` | SEC-004, D-017 | code |
| 22 | **No conversation/message model.** Only `linkedConversationIds[]` on a case. Transcripts and messages are never persisted centrally. | `db/schema.ts`; `domain/case.ts` | D-003, V-006, G-006 | code |
| 23 | **No evidence/provenance store.** `reasons[].sources[{file,id,note}]` on proposals point at pack files by id, but there is no `evidence` table and no `/sources/:id` endpoint. | `domain/agent.ts`, `priority/text.ts` | D-005, D-013, A-024 | code |
| 24 | **Permissive state machine vs blueprint.** Most states can jump directly to `fix_reported` or `resolved_pending_guest_notice`. There is no `investigating/executing/verifying/needs_human` state, and no per-problem-type resolution verifier. | `domain/status.ts:8-67` | A-012, A-021 | code |
| 25 | **API test flakiness**: `beforeAll` PGlite startup exceeds the 10 s hook timeout under load. | `apps/api/vitest.config.ts` | R-* | §1 |
| 26 | **api-client drift** (§2.3) | `packages/api-client/src/clients.ts:117-124, 141-190, 257-264` | R-005 (contract authority) | code |
| 27 | **`personal_data` table unused**; `db/personal-data.ts` is dead code. | `db/personal-data.ts`, `db/schema.ts:78-94` | D-001, SEC-004 | grep |

Not defects, but worth knowing: compensation limits are placeholders (`config/actions.ts:202-215`), the owner budget is a single 300 EUR assumption, and CONTRACT.md "Open questions" 1-10 (plus 13-20 per the a42e680 message) remain open.

---

## 6. `origin/ticket-system` a42e680 classification

a42e680 ("fix(api): review findings: demo path, audit stream, guest links, moves, learning, dedupe") is the only commit in `origin/integration..origin/ticket-system`. Integration already contains it as **a272335** (same message, rebased onto `dc0811d`). I compared the +/- lines of each file's hunks between `a42e680^..a42e680` and `a272335^..a272335`. **17/18 files are identical.** `apps/api/src/app.ts` differs only in one import line (`ApiError` was already imported on integration).
`git merge-tree --write-tree origin/integration origin/ticket-system` returns tree `0477a6565d…`, which equals `origin/integration^{tree}`. **Merging changes nothing.** In the other direction, ticket-system *lacks* 71 integration commits (the voice guest-token endpoint, demo credentials, `priorityReasons`, etc.).

| File (+/-) | Classification | Integration form |
|---|---|---|
| `SECURITY.md` (+22/-?) | Already in integration | a272335, identical |
| `apps/api/README.md` | Already in integration | identical |
| `apps/api/src/app.ts` | Already in integration | a272335 (only the `ApiError` import differs) |
| `apps/api/src/bootstrap.ts` | Already in integration | identical (guest tokens follow demo clock + overlay) |
| `apps/api/src/db/read-models.ts` | Already in integration | identical (approvals, subticket audit) |
| `apps/api/src/station/guest-routes.ts` | Already in integration | identical |
| `apps/api/src/station/routes.ts` | Already in integration | identical (`/approvals`, `/learning/*`, `/actions/:id/execute`) |
| `apps/api/src/station/station.ts` (+510/-?) | Already in integration | identical (station stream, `#autoExecute`, occupancy from moves, `#openOrUpdate` category join, `duplicateOf`) |
| `apps/api/src/store/postgres-event-store.ts` | Already in integration | identical (station view) |
| `apps/api/test/helpers/review.ts` | Already in integration | identical |
| `apps/api/test/helpers/station.ts` | Already in integration | identical |
| `apps/api/test/review-fixes.test.ts` (+317) | Already in integration | identical |
| `packages/tickets/CONTRACT.md` | Already in integration | identical |
| `packages/tickets/RULES.md` | Already in integration | identical |
| `packages/tickets/src/demo/script.ts` | Already in integration | identical |
| `packages/tickets/src/domain/priority.ts` | Already in integration | identical |
| `packages/tickets/src/domain/station.ts` | Already in integration | identical |
| `packages/tickets/src/exports/integration.ts` | Already in integration | identical |

**Verdict: obsolete. Do not merge; archive the branch.** Note that this commit **introduced** two of the defects above: #6 (the "guest report joins the open case for the same reservation and category", review 10) and #2/#3 ("approved one_tap actions run as the system… executed moves become occupancy changes", review 5). Those are now live in integration and need to be reworked, not preserved.

---

## 7. Historical dataset

- **Canonical location:** `arbio_data/data/` (read-only; `arbio_data/{README,HOW_WE_WORK,SITUATIONS}.md` are the rules/narrative). `_meta.json`: `snapshotAt 2026-11-28T10:00:00+01:00`, `Europe/Berlin`, `organisationId 7f3c2a10-…`, "All data is invented".

| File | Records | Contents |
|---|---|---|
| `properties.json` | 11 | city/property/building layers: profile, house rules, access/check-in steps, contacts (`pointOfContacts`, propertyOwner, buildingManagement), operational notes, equipment |
| `units.json` | 10 | unit layer (profile incl. **wifi credentials**, check-in steps, equipment) |
| `reservations.json` | 95 | guest (name, email, phone, language, composition), unit, dates/times, channel |
| `conversations.json` | 39 | historical guest conversations (messages) |
| `cleaning_and_repairs.json` | 99 | jobs (cleaning + repairs), status, schedule, assignee |
| `people.json` | 33 | staff directory, teams, hours |
| `knowledge.json` | 18 | knowledge articles (revisions, tags, links, aiEligible) |
| `smart_locks.json` | 11 devices / 70 access codes | lock devices plus **per-reservation codes** |
| `emails.json` | 5 | emails (owner/partner) |
| `situations.json` | 14 | the 14 scenarios (timed events; "If…" conditionals) |

There is no separate "contacts" file. Contacts are `pointOfContacts` in `properties.json` plus `people.json`.

- **Loaders (three, independent):**
  1. `packages/tickets/src/data/load.ts:28-42`: `loadArbioPack(dir)` validates each file with Zod (`data/schemas.ts:395-405`) → `createArbioDataSource` (`data/in-memory.ts`, indexes and lookups). Used by `apps/api/src/bootstrap.ts:33` (dir = `ARBIO_DATA_DIR` or `apps/api/src/paths.ts:4` → `<repo>/arbio_data/data`) and by tickets tests.
  2. `apps/voice/packages/arbio-ops/src/loader.ts:103-118`: sync `readFileSync`, **no Zod**, reads `apps/voice/fixtures/arbio_data/`. That directory is a **byte-identical copy** of `arbio_data/data/` (verified with `cmp` on all 11 files).
  3. `apps/web/src/domain/data.ts:1-5`: Vite JSON imports, so the data is **bundled into the browser** (defect #20).
- **Nothing is imported into Postgres.** The core mutates the world only through the in-memory occupancy overlay and job plan. The 14 situations are played by `packages/tickets/src/demo/script.ts` (`DEMO_BOOTSTRAP`, `DEMO_EVENT_MAP`, `DEMO_ENABLED_CONDITIONALS`) through `apps/api/src/station/demo.ts`, and by scenario tests (`test/scenarios/*`, 7 of the 14 mapped by hand).

---

## 8. KEEP / REWORK / DELETE

### KEEP (move under the new layers largely as-is)
- **Evidence layer:**
  - `apps/api/src/store/*`: the hash-chained append-only event store, advisory-locked appends, `verifyChain`, `/audit/*`.
  - `drizzle/0001_events_append_only.sql`: trigger and GRANTs.
  - `audit_trail` projection.
- **Platform/security:**
  - `env.ts`, `security/*` (headers, origin/CORS, body limit, client-ip, HMAC verify), `logging/*`, Zen wiring.
  - Better Auth with mandatory TOTP (`auth/better-auth.ts`, `auth/staff.ts`, `auth/routes.ts` allowlist, `auth/provision.ts`).
  - Guest JWT mechanics (`auth/guest-token.ts`), to be extended with tenant and scopes.
  - `db/client.ts` (Postgres/PGlite dual driver).
- **Operations-layer domain (`packages/tickets`):**
  - decider/evolve/replay, the ticket tree and process manager, ownership/handover/shift/`nextActor` (`core/tree.ts`, `decide-tree.ts`), SLA/tick timers;
  - policy tiers and approvers (`config/actions.ts`, `core/policy.ts`, `decide-actions.ts` gates), owner consent, compensation ladder, `PolicyEvaluated`-as-event, the `ALLOWED_SOURCES` matrix (after fixing #9);
  - backup-code gate (`decide-access.ts`, `ReleaseBackupCode`, `CODE_RELEASE_ACTIONS`);
  - building-aware priority (`priority/*`), relocation/compensation helpers, guest-view templates (`guest-view/*`, server-side projection is G-005-friendly);
  - detectors as pure functions; learning with `NEVER_AUTO_ACTION_TYPES` and the lead gate (A-023-compatible);
  - `validatePlannerOutput` + `guardPlanner` (the LLM guardrail); `redact.ts` as a first line of defence;
  - Zod data-pack schemas (`data/schemas.ts`), useful for the D-002 importer.
- **Projections/read models** pattern (`station/projector.ts`, `db/read-models.ts`) and id-only SSE notices.
- **Tests:** the 265 tickets tests, the 7 scenario replays and the 151 API tests are the regression net.
- **`packages/api-client`** as the cross-surface contract, but promoted (see REWORK).

### REWORK
- **`Station` (`apps/api/src/station/station.ts`)** currently mixes intake, correlation, planning, execution, overlay and projection in one 1.2k-LOC class under an in-process lock. Split it into the services in §9. Replace `#serial` with DB-level leases/optimistic retries, and the in-memory overlay/scan state with persisted state.
- **Action execution (A-007/8/10/11):**
  - Replace `ExecuteAction → ActionExecuted` with `ActionProposed → ActionAuthorized → ExecutionStarted → ExecutionConfirmed | ExecutionFailed | ExecutionUnknown`, carrying `{toolId, idempotencyKey, adapterMode: simulated|sandbox|live, providerReceipt}`.
  - Remove `#autoExecute`; authorized actions enqueue jobs in an outbox.
  - Typed `HumanAssertion` for staff "I did it" (who/what/evidence), replacing free-text `result`.
  - `GuestNotified` only after a channel adapter receipt.
- **Correlation (A-014/A-015/A-016):**
  - Introduce `problem_id`, and remove category-only joins (`station.ts:883-887`), `?? open[0]` (`case-service.ts:597`) and `openTicketFor` defaulting (`intents.ts:80-97`).
  - Intents that change state (`guest_reports_fixed/still_broken/confirms_move`) must name a problem/case, or go to a clarification step.
  - Fingerprints: object/equipment id + location + symptom + time window, plus semantic comparison.
- **Fix confirmation (A-021):** remove `bot` from `GuestReportsFixed`/`GuestAnswers`, or downgrade bot reports to `FixReported` only. Add per-problem-type verifiers.
- **State machine (A-012):** map or replace the statuses with `new → investigating → executing → waiting → needs_human → verifying → resolved/failed/cancelled`, and tighten transitions.
- **Planner (A-001/2/3):** make the LLM planner primary behind `guardPlanner`, with the rule planner as fallback and guard. Context comes from the context engine, not "all tickets + whole pack".
- **Job plan:** persist jobs (table + events) instead of `InMemoryJobPlan`.
- **Data:** import the pack into Postgres (D-001/D-002), implement `ArbioDataSource` on SQL, delete the voice fixture copy and remove the web bundle imports.
- **Auth:** add `tenant_id` to every row and claim; build an RBAC/ABAC matrix per endpoint and tool; per-client intake keys (voice/extraction/devices); wire guest-token revocation.
- **Performance:** snapshot or project `Case` state instead of replaying all streams on each `list()`.
- **api-client:** add the missing endpoints, share Zod response schemas with the server, fix the `BackupCodes` types, and stop importing the tickets barrel into browsers (export only types/templates from a browser-safe entry).
- **Expose missing staff commands** (`ConfirmFix`, `CompleteSubticket`, owner consent, notes, cancel/reopen) as typed tools/endpoints.
- **Tests:** raise `hookTimeout` / share PGlite.

### DELETE
- `origin/ticket-system` branch (obsolete; §6).
- `CaseService.#byExtraction` / `#byDedupeKey` (dead in the API path, misleading).
- `apps/api/src/db/personal-data.ts` plus the `personal_data` table, unless D-001 adopts it deliberately.
- `#executedOccupancyChanges` (moves/extensions → occupancy), once PMS receipts drive occupancy.
- The demo-only `detectorSweep` invocation path, once detectors become scheduled event producers. Keep the demo *harness* as a simulation adapter.
- `apps/web/src/domain/data.ts` raw pack imports and invented codes; `apps/voice/fixtures/arbio_data/` duplicate (owner: other surveys/agents).

---

## 9. Proposed module boundaries

All of these sit in `apps/api/src/*` (impure services) on top of `packages/tickets` (pure domain), and share one `RequestContext{tenantId, actor, scopes, correlationId}`.

```
apps/api/src/
  intake/        normalize+authenticate+persist turns/events → ConversationTurn, ExternalSignal (idempotent)
  correlation/   problem fingerprinting → {problemId, caseId, incidentId} + explanation (A-014..016)
  context/       context engine (retrieval + provenance)
  history/       history/memory engine
  agent/         the ONE planner service (+ models/)
  policy/        policy & permission engine
  tools/         typed tool registry
  jobs/          durable job runner / scheduler / outbox
  integrations/  adapters (pms, comms, maintenance, locks, iot, payments), each simulated|sandbox|live|degraded
  verification/  per-problem-type resolution verifiers (A-021)
  data/import/   deterministic pack → SQL importer (D-002)
packages/tickets  pure domain: state machine, decider, events, policy rules-as-data, guest-view
packages/api-client  authoritative contract (Zod schemas shared with server)
```

| Module | Owns | Public interface (sketch) | Built from today's code | Must not |
|---|---|---|---|---|
| **Context engine** `apps/api/src/context` | Assembling a role-scoped, provenance-tagged snapshot for one case/problem | `assemble({tenantId, caseId\|problemId, role, purpose}) → ContextSnapshot{case, reservation, property/unit, policyVersion, openIncidents, pendingActions, evidence[]: {evidenceId, sourceType, sourceId, excerpt, score, visibility}}`; `getSource(id)` for `GET /sources/:id` | `ArbioDataSource` port (`data/source.ts`) re-implemented on SQL; `ResolvedUnit` resolution; `assessPriority` reasons/sources; `redact.ts` / `packSecretsOf` as the outbound filter | Return access codes or secrets (SEC-005); bypass visibility (D-011); call tools |
| **History engine** `apps/api/src/history` | Conversations, messages, historical repairs/resolutions, staff feedback; FTS (+ optional pgvector); episodic memory | `appendTurn(conversationId, turn)`; `searchSimilar(problemSignature, k) → ranked[{resolutionId, outcome, evidenceId, why}]`; `recordResolution(problemId, …)`; `recordFeedback(runId, correction)` | Nothing yet. Seed from `conversations.json` and `cleaning_and_repairs.json` via the importer. Learning stats (`agent/learning.ts`) move here as *ranking* signals. | Mutate policy/authority (A-023) |
| **Planner** `apps/api/src/agent` (+ `packages/tickets/src/agent` types) | The single planning service for voice, web, jobs and copilot | `plan({trigger, context: ContextSnapshot, budget}) → PlanResult{problemUpdate, evidenceNeeded, proposedActions[ToolCallIntent], followups, confidence, humanReason, plannerId, degraded}` | `Planner` port + `PlannerTrigger`, `ProposalSchema`, `validatePlannerOutput`, `guardPlanner`; `rule-planner.ts` as fallback/guard; `cards.ts` for approval cards | Execute anything; see secrets; emit events directly (it goes via the case service) |
| **Policy engine** `apps/api/src/policy` (rules in `packages/tickets/src/config`) | auto / approval / forbidden for (actor, tool, params, case); versioned policies (D-014) | `authorize({actor, tool, params, caseState, policyVersion}) → {decision: auto\|needs_approval{approver}\|forbidden, rule, reason}` (always also emitted as `PolicyEvaluated`) | `ACTION_POLICY`, `core/policy.ts` (`resolveActionPolicy`, `approverForAmount`), consent rules, `ALLOWED_SOURCES`, `NEVER_AUTO_ACTION_TYPES`, `backupAccessGate`, learning `applyPolicy` (lead-approved versions) | Be influenced by LLM output or learned behaviour without a versioned, human-approved change |
| **Tool registry** `apps/api/src/tools` | Every executable action as a typed tool | `ToolDef{id, inputSchema, resultSchema, requiredScopes, sideEffect: none\|idempotent\|non_idempotent, idempotencyKeyOf(input), timeoutMs, retryClass, adapter}`; `invoke(toolId, input, ctx) → enqueues job` | `ActionType` enum + `ACTION_POLICY.why` → initial tool list (send_guest_message, create_job, book_technician, relocate_guest, release_backup_code, …); `CODE_RELEASE_ACTIONS` → high-risk scope | Run synchronously inside a request; produce "executed" without an adapter result |
| **Job runner** `apps/api/src/jobs` | Durable outbox, follow-up timers, retries, leases; replaces `setInterval(tick)` and `#autoExecute` | Postgres tables `jobs`/`outbox` (status, attempts, lease_until, idempotency_key, next_run_at); `enqueue`, `schedule(caseId, at, kind)`, worker loop with `SELECT … FOR UPDATE SKIP LOCKED`; outcome → `ExecutionConfirmed\|Failed\|Unknown` events | `core/tick.ts` timers (SLA, handover escalation, shift-end, guest update) become scheduled jobs; detectors become scheduled producers into intake/correlation (A-018); `InMemoryJobPlan` is replaced by a persisted job plan | Rely on process memory; blindly retry `non_idempotent` tools after a timeout (A-011) |

**Case service boundary (operations core):** keep `packages/tickets` `decide/evolve` as the only writer of case state. The new `apps/api/src/cases` service wraps `CaseService`. It adds `problem_id`, DB-backed optimistic concurrency/leases instead of `#serial`, snapshot projections instead of `list()` full replays, and becomes the only thing the planner, tools and jobs talk to for state changes.
