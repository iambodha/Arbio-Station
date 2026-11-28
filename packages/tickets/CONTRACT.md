# Case core contract (v2: ticket tree, ownership, agent loop, API)

> Source of truth: the Zod schemas in `src/domain/`. Types are `z.infer` of the schemas, so
> code and contract cannot drift. This file explains them for the frontend, voice/chat and
> extraction teammates. HTTP endpoints: `apps/api/README.md`.

Words: a **ticket** is an incident, a case or a subticket. A **job** is an entry in the
cleaning and repair plan. "Owner" always means the apartment owner (`propertyOwner`).
Responsibility is `owningTeam` / `assignee` / `guestOwnerTeam`, never "owner".

## 1. GuestCaseInput (extraction → `POST /intake/guest-case`)

`src/domain/guest-case.ts`. **Untrusted.** Strict object: unknown keys are rejected, so the
extraction cannot set tiers, approvers, teams or amounts.

```jsonc
{
  "schemaVersion": 1,
  "extractionId": "ext-…",              // idempotency key; the same id twice = no change
  "conversationId": "fe0122b6-…",
  "reservationId": "rsv-3eeb36b503f1",
  "unitId": "unt-a80ad179fd0b",         // optional; must match the reservation's unit
  "reportedAt": "2026-11-28T07:48:00+01:00", // first guest report; the SLA clock starts here
  "language": "en",
  "category": "heating_hot_water",
  "title": "No heating and no hot water, boiler shows F.28",
  "summary": "…",
  "suggestedPriority": "high",          // a suggestion; the core applies safety floors
  "symptoms": ["F.28 on boiler"], "selfHelpTried": ["boiler reset"],
  "guestRequests": [{ "kind": "hotel", "detail": "tonight" }],
  "vulnerableGuests": true, "reviewThreat": false,
  "demandedCompensation": { "percentOfStay": 40 }, // recorded, never the proposed amount
  "impact": { "nightsAffected": 1, "severity": "severe" },
  "confidence": 0.9
}
```

A second voice extraction with the same explicit per-problem key (embedded after the
sequence in `bipo-ext-<conversationId>-<sequence>-<problemKey>`) updates the active case
facts (`UpdateFacts`). Other extractions open distinct cases; conversation alone is never identity. Latest fact wins; every revision stays in `factsHistory`. Extraction may raise
priority, never lower it.

## 2. Ticket tree and ownership

```
incident (building scope, own stream)
 ├─ subticket (work for exactly one internal team, inside the incident's stream)
 └─ case (one guest problem, own stream, live child; owned by Guest Communication)
     └─ subticket
```

- A building problem (HOW_WE_WORK §11) becomes an **incident**; each affected guest keeps a
  **live child case** (the reporter's own case, plus proactive cases for other guests in the
  building or arriving). The incident's fix confirms each child; a child closes once its
  guest is told; the incident closes last. `merged` is for true duplicates only.
- A parent cannot close while a child is open. `blockingChild` = the open child with the
  earliest due time.

Ownership fields on every root ticket and subticket: `owningTeam`, `assignee` (staffId or
null), `pendingHandover`, `shiftEndPrompt`, `nextActor`.

| Command (all with `ticketId` = root or subticket) | Rule |
|---|---|
| `ClaimTicket` | only the owning team; a lead may take over from a colleague |
| `ReleaseTicket { reason }` | the assignee or a lead |
| `HandOverTicket { toTeam, toAssignee?, reason }` | stays **pending** until accepted; escalated once to the receiving team's lead after `config.handover.acceptWithinMinutes` (15) |
| `AcceptHandover` / `DeclineHandover { reason }` | only the receiving team (or the named person, or a lead) |

`PendingHandover { id, fromTeam, fromAssignee, toTeam, toAssignee, reason, requestedAt,
requestedBy, escalatedAt, escalatedTo }`. Shift end: 30 min before an assignee goes off duty
(people.json hours) the ticket gets `shiftEndPrompt { assignee, offDutyAt }` ("hand over now").

### nextActor

Every ticket and subticket says **who must act next**: exactly one person, team, guest or
external party, with the reason in plain words.

```jsonc
{ "kind": "person | team | guest | external_party",
  "id": "lena.hartmann | property_management_de | rsv-… | HV Brandl",
  "team": "guest_comm_de_at",          // the person's team, or the team that chases
  "reason": "Accept or decline the handover from guest comm de at: Boiler",
  "dueAt": "2026-11-28T09:15:00.000Z",
  "ticketId": "cas-…" }                // where the move is needed: this ticket or a child
```

Precedence for a root ticket (first that applies): closed → owning team · pending handover →
receiver (or the escalation target) · shift-end prompt → assignee · an action waits for
approval → its approver · owner consent → PM / the owner · waiting on the guest → the guest ·
waiting on an external party → that party (chased by a team) · fix reported → Guest
Communication · resolved, guest not told → Guest Communication · an open child due earlier →
the child's nextActor · otherwise assignee, else owning team. Full table:
`docs/specs/STATUS-lane-A.md`.

## 3. Case (root ticket)

`src/domain/case.ts` → `CaseSchema`. Main fields:

| Field | Meaning |
|---|---|
| `id`, `ticketKind` | `cas-` + 12 hex; `incident \| case` |
| `title`, `category`, `priority`, `scope` | priority `urgent \| high \| medium \| low`; scope `reservation \| unit \| building \| property` |
| `priorityReasons` | human-readable reasons of the latest priority change (`PriorityChanged.reasons`); `[]` until re-assessed. Also on building-view ticket summaries |
| `refs` | `{ reservationIds[], unitIds[], buildingId, propertyId }` |
| `affectedReservations[]` | `{ reservationId, unitId, relation, language }`, relation `reporter \| in_stay \| arriving \| double_booked` |
| `owningTeam`, `assignee`, `pendingHandover`, `shiftEndPrompt`, `nextActor` | ownership (§2) |
| `guestOwnerTeam`, `guestVisibility` | `guest_comm_de_at` for guest-facing cases; `always \| after_notice` |
| `parentId`, `parent`, `childCaseIds`, `childCases`, `children`, `blockingChild` | tree (§2) |
| `status`, `waitingOn`, `waitingReason`, `dueAt`, `expectedResolutionAt` | state machine below; honest ETA for guests |
| `subtickets[]`, `actions[]`, `ownerConsents[]`, `internalNotes[]` | work, approvals, owner consent |
| `proposals[]`, `decisions[]` | the agent loop (§5) |
| `guestNotices[]`, `externalReports[]`, `reservationChanges[]`, `linkedJobIds[]`, `warnings[]`, `escalations[]`, `fix` | history |
| `guestFacingStatus` | derived: `received \| working_on_it \| waiting_for_partner \| waiting_for_you \| fixed_please_confirm \| resolved \| closed` |
| `version` | number of events (optimistic concurrency) |

Status machine (exact table: `STATUS_TRANSITIONS` in `src/domain/status.ts`):

```
open ─┬─> in_progress ─┬─> awaiting_approval ──┐
      │                ├─> waiting_on_guest     ├─> fix_reported ─> resolved_pending_guest_notice ─> closed
      │                └─> waiting_on_external ─┘                                    ^                 │
      └─> cancelled / merged (terminal)                                              └── reopen ───────┘
```

Close guard: fix confirmed, every reporting or informed guest got a `resolution` notice after
it, no open subtickets or child cases, no pending actions.

### Subticket

```jsonc
{ "id": "tsk-…", "ticketKind": "subticket", "parentId": "cas-…", "kind": "organise_technician",
  "owningTeam": "property_management_de", "assignee": null, "pendingHandover": null,
  "shiftEndPrompt": null, "description": "…", "status": "open | in_progress | blocked | done | cancelled",
  "priority": "urgent", "dueAt": "…", "jobId": 31961140,
  "externalParty": { "kind": "technician", "name": "Haustechnik Kowalczyk" },
  "blockedBy": { "kind": "owner_consent | action | subticket | external_party", "ref": "…" },
  "needsLead": false, "nextActor": { … } }
```

### Action

```jsonc
{ "id": "act-…", "type": "book_technician", "tier": "safe_auto | one_tap | human_only",
  "requiredApprover": { "kind": "team", "team": "property_management_de" }
                   // | { "kind": "team_lead", "team": … } | { "kind": "finops_and_senior" } | { "kind": "none" }
  , "needsOwnerConsent": true, "consentId": "cns-…",
  "state": "proposed | approved | rejected | executed",
  "amount": { "amount": 340, "currency": "EUR" }, "params": { "visitAt": "…" },
  "reason": "…", "policyNotes": ["Over the owner's budget of 300 EUR …"],
  "approvals": [{ "actorId": "…", "team": "…", "covers": "full | finops | senior", "at": "…" }] }
```

Tier and approver are **computed by the core** (`ACTION_POLICY`, amount, case, who is on
duty). Callers only choose `type`, `amountEur`, `params`, `reason`; `params.reservationId` must
be a guest of the case. Without a person, the API runs only `safe_auto` actions and `one_tap`
actions a person approved (once owner consent allows); `human_only` actions are executed by a
person (`POST /tickets/:id/actions/:actionId/execute`). Actions that hand out codes never run
through `ExecuteAction` (only `ReleaseBackupCode`).

## 4. Intents (voice/chat bot → `POST /intake/intent`)

`src/domain/intent.ts` → `IntentSchema`. **Bots send intents, never actions.** Strict object.

```jsonc
{ "schemaVersion": 1,
  "intentId": "bipo-…",                 // idempotency key
  "kind": "guest_needs_backup_access",
  "channel": "voice | chat",
  "botId": "bipo",
  "reservationId": "rsv-198d6c3f0eda",
  "conversationId": "…",                // optional
  "ticketId": "cas-…",                  // optional: the ticket the bot talked about
  "occurredAt": "2026-11-28T23:40:00+01:00",
  "details": { "requestedTime": "12:00", "requestedDate": "2026-11-29", "nights": 1, "text": "…" },
  "confidence": 0.9 }
```

`kind`: `guest_reports_problem, guest_requests_hotel, guest_requests_relocation,
guest_requests_compensation, guest_requests_late_checkout, guest_requests_early_checkin,
guest_requests_extension, guest_reports_fixed, guest_reports_still_broken,
guest_confirms_move, guest_declines_move, guest_needs_backup_access, guest_asks_question`.

What happens: guest statements (fixed, still broken, yes/no to a move) first become facts on
the ticket (the core decides: a bot never confirms a fix alone); then the intent becomes a
**proposal** on the guest's open ticket (or a new ticket), which staff decide on a card.
Errors: `UNKNOWN_RESERVATION`, `UNKNOWN_TICKET` (e.g. "still broken" without a ticket),
`RESERVATION_NOT_IN_CASE` (the ticket is another guest's).

The guest app sends the same intents via `POST /guest/intents` (`{ intentId, kind, ticketId?,
details? }`); the reservation always comes from the guest token.

## 5. External events (`POST /intake/external-event`)

`ExternalEventInputSchema`: `{ schemaVersion: 1, eventId, kind, occurredAt, party?,
ticketId?, reservationId?, unitId?, smartLockId?, jobId?, text, outcome?, batteryLevel?,
reservation? }`, kind `technician_note | email | device_event | partner_update | phone_call |
new_booking | cancellation | outside_world`.

- With `ticketId` + `party` + `outcome`: an `ExternalPartyReported` on the ticket, then the
  planner reacts (e.g. "fixed" → ask the guest to confirm; a quote → owner budget check).
- `new_booking` (with `reservation`) / `cancellation` (with `reservationId`): an **occupancy
  change**. Every repair in that building or property is re-assessed (`assessPriority`, with
  reasons), and the planner proposes moves or repairs. Changes survive restarts.

## 6. Proposals, decision cards and decisions (frontend)

A **proposal** (`ProposalSchema`) is what the agent suggests for one trigger:
`{ id, plannerId: "rules@1", trigger: { kind, ref }, ticketId | null, title, summary,
steps[], alternatives[{ id, label, steps[] }], reasons[{ code, text, sources[] }],
sources[{ file, id, note }], confidence }`. Steps: `open_ticket`, `open_subticket`,
`set_owner`, `set_priority`, `propose_action { actionType, amountEur, params, reason }`,
`guest_message { reservationId, templateKey, language }` (templates only, never free text).

A **decision card** (`GET /inbox`, `DecisionCardSchema`) is the read model for "read and
confirm" in one look, only for what this person's team and role may decide, most urgent first:

```jsonc
{ "id": "card:pro-…", "subject": { "kind": "proposal", "proposalId": "pro-…" },
  // or { "kind": "action", "actionId": "act-…" } for an action waiting for approval
  "ticketId": "cas-…", "buildingId": "bld-…",
  "title": "Move the guest to Hofgarten Top 12; repair Classic 3 after",
  "summary": "…",                        // at most two lines
  "recommended": { "id": "recommended", "label": "…", "tier": "one_tap", "steps": [ … ], "consequences": [ … ] },
  "alternatives": [{ "id": "book_hotel", "label": "Book a hotel instead", "tier": "one_tap", "steps": [ … ], "consequences": [ … ] }],
  "reasons": [{ "code": "free_unit_same_building", "text": "…", "sources": [{ "file": "units.json", "id": "unt-…", "note": "…" }] }],
  "consequences": ["…"], "deadline": "…", "requiredApprover": { "kind": "team", "team": "guest_comm_de_at" },
  "priority": "urgent", "createdAt": "…" }
```

Card text is redacted: no guest names, contact details or codes. An `edit` may change values
(amounts, times, params), never a step's `kind`, `ticketId`, `actionType`, `reservationId` or
`templateKey`; edited steps are checked like planner output.

**`POST /decisions`**: one decision, or `{ "decisions": [ … ] }` for several cards at once:

```jsonc
{ "cardId": "card:pro-…", "outcome": "confirm | choose_alternative | edit | reject",
  "optionId": "book_hotel",                                     // choose_alternative
  "edits": [{ "path": "steps.0.amountEur", "from": 236, "to": 118 }], // edit
  "reason": "Half the nightly rate for a cold night" }
```

The server fills `id`, `ticketId`, `subject`, `decidedBy`, `decidedAt`, records
`DecisionRecorded` first, then runs the steps as the deciding person (actions they may approve
in full are approved in the same tap; the move is approved before the guest is told). The core
still checks authority on every command: anything outside the person's authority stays
pending and becomes someone else's card (reported as `denials`). Response: `{ results: [{
cardId, ok, decisionId, ticketId, denials[] } | { cardId, ok: false, error: { code, message }
}] }`, status 200 (all ok), 207 (some), 422 (none).

**Learning:** every decision is observed on the `policy` stream: acceptance stats per action
type; the same correction 3× → a rule suggestion; ≥ 90 % accepted unchanged over ≥ 20
decisions → an autonomy suggestion. Learning suggestions never widen action authority; versioned policy alone sets automation tiers; backup codes, remote unlock, refunds, cancellations and owner contact never
become automatic.

## 7. Guest view (`GET /guest/status`)

`toGuestView(case, reservationId, { data, incident? })` → `{ reservationId, language, status,
headline, nextStep, timeWindow: { until, text } | null, tips[], updatedAt }`, text from
templates only (en + de, else en). Never internal notes, costs, staff names, owner info or
other guests' data. `null` (left out) when the guest should see nothing yet.

`GET /guest/status` → `{ reservationId, tickets: GuestView[], backupCodeReady: boolean }`.

### Backup code (Phase 4, `POST /guest/backup-code`)

`guest_needs_backup_access` → a proposal with `release_backup_code` (one tap, Guest
Communication; remote unlock as the alternative). Once a person confirmed it,
`backupCodeReady` is true and the guest's app calls `POST /guest/backup-code`. The core command
`ReleaseBackupCode` releases only when: approved; the actor is the verified guest of exactly
that reservation; inside the booking window (arrival day 00:00 until check-out); the sources
agree (Studio 11's unit notes and knowledge disagree → refused, a person checks on site); a code
is valid now. `AccessCodeReleased { reservationId, actionId, resourceRef: "slc-…", kind,
channel }` records resource ids only. The response `{ codes: [{ resourceId, lockId, code,
validUntil }] }` is the only place a code appears (no-store; never stored, logged, projected,
put into a card or planner context). Once only.

## 8. Commands, actors and events

`CommandSchema` (`src/domain/commands.ts`): one discriminated union on `type`, every command
has `caseId` and `actor`. The API builds the actor after authentication:

```jsonc
{ "source": "staff", "staffId": "lena.hartmann", "team": "guest_comm_de_at", "roles": ["lead"], "sessionId": "…", "mfaVerified": true }
{ "source": "guest", "reservationId": "rsv-…", "sessionId": "<guest token jti>" }
{ "source": "bot", "botId": "bipo" }   { "source": "system" }   { "source": "arbio_data" }
{ "source": "external_party", "party": { "kind": "technician", "name": "…" } }
```

Envelope on every event (`CaseEventSchema`, `LearningEventSchema`):

```jsonc
{ "eventId": "cas-…:7", "caseId": "cas-…", "seq": 7, "type": "ActionApproved", "payload": { … },
  "source": "staff", "actorId": "lena.hartmann", "sessionId": "…", "mfaVerified": true,
  "approvedBy": null,          // the approving human when a bot or the system executes
  "occurredAt": "…", "timerKey": null }
```

Case event types: `CaseOpened, FactsUpdated, PriorityChanged, SubticketOpened,
SubticketStatusChanged, SubticketCompleted, SubticketCancelled, TicketClaimed,
TicketReleased, HandoverRequested, HandoverAccepted, HandoverDeclined, HandoverEscalated,
ShiftEndPrompted, AttachedToIncident, ChildTicketUpdated, ParentTicketUpdated,
ProposalRecorded, DecisionRecorded, AccessCodeReleased, StatusChanged, InternalNoteAdded,
PolicyEvaluated, ActionProposed, ActionApprovalAdded, ActionApproved, ActionRejected,
ActionExecuted, ApprovalRerouted, ApproverUnavailable, OwnerConsentRequested,
OwnerReplyRecorded, OwnerConsentOverridden, ConversationLinked, ReservationLinked,
MergedIntoIncident, ChildCaseAttached, GuestNotified, FixReported, FixConfirmed, FixDisputed,
GuestAnswered, ExternalPartyReported, ExpectedResolutionChanged, ReservationChangeRecorded,
JobLinked, JobChangeRecorded, WarningRaised, CaseReopened, CaseCancelled, SlaDueSoon,
SlaBreached, GuestUpdateDue, EscalationStepReached`.

`PolicyEvaluated { subject, actionType, actionId, allowed, rule, reason }` records every
policy decision, **including denials**. Events are the audit log and the staff timeline.

Two more streams share the envelope (`streamId` instead of `caseId`): `policy` (learning:
`DecisionObserved, RuleSuggested, RuleSuggestionDecided, AutonomySuggested,
AutonomySuggestionDismissed, ActionTypePromoted, LearningPolicyEvaluated`) and `station`
(`GuestLinkIssued, GuestIntentReceived, OccupancyChangeRecorded, CleaningPlanChanged`: resource
ids only), so guest links, guest-app intents and every occupancy change are in the hash chain.

`GET /stream` (staff, SSE) sends id-only notices `{ streamId, seq, type, occurredAt }` after
the read tables are updated; clients refetch what they show. `DemoReset` (stream `demo`) means
"reload everything".

## Open questions

1. **Compensation limits** are placeholders (GC ≤ 100 EUR, GX ≤ 500 EUR, above: senior + FinOps). Real numbers?
2. **Owner budget** for properties other than Lindenhof: we assume 300 EUR. Real budgets per owner?
3. **Who is "PM lead on duty"** on a weekend when the lead is off? We take the `lead` role from the authenticated actor.
4. **First-response SLA vs fix SLA**: should there also be a time-to-fix target per category?
5. **`impact.severity`** comes from extraction and drives suggested compensation. Should extraction set severity at all?
6. **Hotel approver**: weekdays Guest Experience, otherwise PM lead (pages disagree, HOW_WE_WORK §10). Moves (`relocate_guest`) are one tap for Guest Communication.
7. **Building incident**: escalation is a staff action (`POST /tickets/:id/escalate`). Should a report in a shared-system building open the incident automatically?
8. **Double booking**: which booking moves? We suggest the one booked later; Central Ops decides.
9. **Early check-in** free or paid (HOW_WE_WORK §2): not modelled; no amount.
10. **Proactive cases** (e.g. lock battery) stay hidden from guests until Guest Communication told them; only building incidents are visible at once. OK?
11. **Cleaning duration**: median of past departure cleanings per unit vs. unit notes ("3h"). OK to trust the plan's history?
12. **Technician estimates** ("180 EUR call-out plus hours") are not structured; who enters the amount that drives the owner-budget check?
13. **Backup code**: the release hands over the agreed key box code (the backup key, §6.2) plus the guest's own smart-lock codes valid now; it is refused when the sources disagree (Studio 11). One person (Guest Communication) approves; there is no four-eyes rule because a lockout at night has one person on the phone. OK?
14. **"Admin" for demo controls**: any lead (2FA). Is there a separate admin role?
15. **Guest links** are issued by Guest Communication or a lead only, and every link is audited (`GuestLinkIssued`). Should links be sent by the platform instead of handed out?
16. **Scaling out**: one API process (in-process write lock, SSE bus, replay cache and rate limiter). Several processes need a shared lock/bus/cache (e.g. Postgres advisory locks and LISTEN/NOTIFY).
17. **Job plan persistence**: partner job changes are replayed after a restart; jobs created by an executed `create_job` and jobs marked finished live only in the in-memory job plan (the case events still record them). Persist the job plan?
18. **"Available for the remaining nights"** (spec, building-aware priority): a repair drops to low when a suitable unit is free from at most 24 h from now (after its departure cleaning) until check-out, as in the spec's S07 scenario (Top 12 is free from Sunday). The guest may spend one more night in the flat with the problem. Lockouts (`access`) are never lowered, and an assessment never goes below the safety floors. Should the replacement have to cover tonight?
19. **HMAC scope**: the signature covers `timestamp + "." + body`, not the method and path; the replay cache stops re-use on another route. Bind the path too (a protocol change for the voice and extraction teams)?
20. **`personal_data` table**: ready (by id, erasable per reservation) but no producer yet; guest names, emails and phones still come from the data pack. Who writes contact data from conversations?

| Operational rule | Source |
|---|---|
| A reported fix is tracked per problem; only that problem may receive guest confirmation. Bots report fixes but never confirm them. | Blueprint A-008/A-021; W3a review m-2 |
| Approval expiry follows capability policy; expiry cancels the action, with rejection or takeover still available. Four-eyes partial votes never mean approval. | Blueprint A-019; W3a review M-1/m-4 |
| Learning cannot widen action authority. Structured tool arguments, receipts and fingerprint labels retain their values; only known free text is redacted. | Blueprint A-023/A-011; W3a review B-2 |
| Active object and location remain correlation candidates regardless of age; changed symptoms require clarification. Voice intake uses explicit stable problem keys. | Blueprint A-014/A-015; W3a review M-2/m-5 |
