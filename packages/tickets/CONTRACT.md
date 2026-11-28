# Case core contract: PROPOSAL for team review

> **Status: proposal.** Voice runtime/playbook and guest app/extraction: please comment before
> Sunday 10:00. Source of truth is the Zod schemas in `src/domain/`; this file explains them.
> Types are inferred from the schemas (`z.infer`), so code and contract cannot drift.

Words: a **case** is Arbio's ticket. A **job** is an entry in the cleaning and repair plan.
"Owner" always means the apartment owner (`propertyOwner`). Responsibility is
`responsibleTeam` / `guestOwnerTeam`, never "owner".

## 1. GuestCaseInput (extraction → core)

`src/domain/guest-case.ts`. **Untrusted.** Strict object: unknown keys are rejected, so the
extraction cannot set tiers, approvers, teams or amounts to pay.

```jsonc
{
  "schemaVersion": 1,
  "extractionId": "ext-…",              // idempotency key; same id twice = no change
  "conversationId": "fe0122b6-…",
  "reservationId": "rsv-3eeb36b503f1",
  "unitId": "unt-a80ad179fd0b",         // optional; must match the reservation's unit
  "reportedAt": "2026-11-28T07:48:00+01:00", // first guest report; SLA clock starts here
  "language": "en",
  "category": "heating_hot_water",      // see Category below
  "title": "No heating and no hot water, boiler shows F.28",
  "summary": "…",
  "suggestedPriority": "high",          // suggestion only; core applies safety floors
  "symptoms": ["F.28 on boiler"],
  "selfHelpTried": ["boiler reset"],
  "guestRequests": [{ "kind": "hotel", "detail": "tonight" }],
  "vulnerableGuests": true,              // small child, illness, …
  "reviewThreat": false,                 // recorded, never changes priority or money
  "demandedCompensation": { "percentOfStay": 40 }, // recorded, never the proposed amount
  "impact": { "nightsAffected": 1, "severity": "severe" },
  "confidence": 0.9
}
```

`guestRequests[].kind`: `repair | relocation | hotel | compensation | refund | late_checkout |
early_checkin | extension | item | information | other` (+ optional `requestedTime` HH:MM,
`requestedDate` YYYY-MM-DD).

A corrected extraction is sent again with a **new** `extractionId` (`UpdateFacts`). Latest fact
wins; every revision stays in `factsHistory`. Extraction may raise priority, never lower it.

## 2. Case

`src/domain/case.ts` → `CaseSchema`.

| Field | Meaning |
|---|---|
| `id` | `cas-` + 12 hex |
| `title`, `category`, `priority` | `priority`: `urgent \| high \| medium \| low` |
| `scope` | `reservation \| unit \| building \| property` |
| `refs` | `{ reservationIds[], unitIds[], buildingId, propertyId }` |
| `affectedReservations[]` | `{ reservationId, unitId, relation, language }`, relation `reporter \| in_stay \| arriving \| double_booked`. Drives each guest's view. |
| `responsibleTeam` | team doing the main work (e.g. `property_management_de`) |
| `guestOwnerTeam` | `guest_comm_de_at` for guest-facing cases, `null` for internal ones |
| `guestVisibility` | `always \| after_notice` (double bookings stay hidden until Guest Communication has told that guest) |
| `linkedConversationIds[]` | |
| `parentIncidentId`, `childCaseIds[]` | building incidents and their per-guest children |
| `status` | state machine below |
| `waitingOn` | derived: `team \| guest \| approval \| owner_consent \| external_party \| none` |
| `waitingReason` | `building_management \| technician_visit \| spare_part \| cleaning \| replacement_unit \| owner \| calendar` |
| `dueAt` | first-response SLA (see RULES.md §SLA) |
| `expectedResolutionAt` (+ `expectedResolutionPrecision: time \| day`) | honest ETA shown to guests |
| `tasks[]`, `actions[]`, `ownerConsents[]`, `internalNotes[]` | below |
| `guestNotices[]` | what each guest was told and when (`first_response \| update \| warning \| offer \| question \| resolution`) |
| `externalReports[]` | technician notes, building management replies |
| `reservationChanges[]`, `linkedJobIds[]` | late check-outs, extensions; jobs in the plan |
| `warnings[]` | e.g. `platform_cancellation_penalty` with a deadline |
| `fix` | `{ reportedAt, reportedBy, confirmedAt, confirmedBy: guest \| staff }` |
| `guestFacingStatus` | derived: `received \| working_on_it \| waiting_for_partner \| waiting_for_you \| fixed_please_confirm \| resolved \| closed` |
| `createdAt`, `updatedAt`, `version` | `version` = number of events, for optimistic concurrency |

### Status machine

```
open ─┬─> in_progress ─┬─> awaiting_approval ──┐
      │                ├─> waiting_on_guest     ├─> fix_reported ─> resolved_pending_guest_notice ─> closed
      │                └─> waiting_on_external ─┘                                    ^                 │
      └─> cancelled / merged (terminal)                                              └── reopen ───────┘
```

Exact table: `STATUS_TRANSITIONS` in `src/domain/status.ts`. **Close guard**: fix confirmed,
every reporting or already-informed guest got a `resolution` notice after the confirmation,
no open tasks, no pending actions; moves need the guest's own confirmation.

## 3. Task

```jsonc
{ "id": "tsk-…", "kind": "contact_building_management", "team": "property_management_de",
  "description": "…", "status": "open | done | cancelled", "priority": "urgent",
  "dueAt": "…", "jobId": 31961140, "externalParty": { "kind": "building_management", "name": "Petra Brandl" },
  "blockedBy": { "kind": "owner_consent", "ref": "cns-…" }, "needsLead": false,
  "handovers": [{ "from": "guest_comm_de_at", "to": "property_management_de", "at": "…", "reason": "…" }] }
```

Exactly one `team` per task, always an internal team. External parties (technician, cleaning
partner, building management) are `externalParty`; an internal team chases them.

## 4. Action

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

Tier and approver are **computed by the core** from `ACTION_POLICY` (config), the amount, the
case and who is on duty. Callers only choose `type`, `amountEur`, `params`, `reason`.

## 5. Commands and actors

`CommandSchema` in `src/domain/commands.ts`: one discriminated union on `type`, every command
has `caseId` and `actor`. Actor is built by the API layer after authentication:

```jsonc
{ "source": "staff", "staffId": "…", "team": "guest_comm_de_at", "roles": ["lead"] }
{ "source": "bot", "botId": "bipo" }          { "source": "guest", "reservationId": "rsv-…" }
{ "source": "system" }  { "source": "arbio_data" }  { "source": "external_party", "party": { "kind": "technician", "name": "…" } }
```

## 6. CaseEvent

`CaseEventSchema` in `src/domain/events.ts`. Envelope on every event:

```jsonc
{ "eventId": "cas-…:7", "caseId": "cas-…", "seq": 7, "type": "ActionProposed",
  "payload": { … }, "source": "bot", "actorId": "bipo",
  "occurredAt": "2026-11-28T12:30:00.000Z", "timerKey": null }
```

Types: `CaseOpened, FactsUpdated, PriorityChanged, ResponsibleTeamChanged, TaskAdded,
TaskHandedOver, TaskCompleted, TaskCancelled, StatusChanged, InternalNoteAdded,
PolicyEvaluated, ActionProposed, ActionApprovalAdded, ActionApproved, ActionRejected,
ActionExecuted, ApprovalRerouted, ApproverUnavailable, OwnerConsentRequested,
OwnerReplyRecorded, OwnerConsentOverridden, ConversationLinked, ReservationLinked,
MergedIntoIncident, ChildCaseAttached, GuestNotified, FixReported, FixConfirmed, FixDisputed,
GuestAnswered, ExternalPartyReported, ExpectedResolutionChanged, ReservationChangeRecorded,
JobLinked, JobChangeRecorded, WarningRaised, CaseReopened, CaseCancelled, SlaDueSoon,
SlaBreached, GuestUpdateDue, EscalationStepReached`.

`PolicyEvaluated { subject, actionType, actionId, allowed, rule, reason }` records every
policy decision, **including denials**. Events are the audit log and the staff timeline.

## 7. Guest view (core → guest app / voice)

`toGuestView(case, reservationId, { data, incident? })` → `{ reservationId, language, status,
headline, nextStep, timeWindow: { until, text } | null, tips[], updatedAt }`, text from
templates only (en + de, else en). Never contains internal notes, costs, staff names, owner
info or other guests' data. Returns `null` when the guest should see nothing yet (not their
case, or a proactive case Guest Communication has not told them about). For a merged child
case pass its incident: the guest sees the incident, only what applies to them.

Example (Daniel, arriving into the front building incident):

```json
{ "language": "en", "status": "waiting_for_partner",
  "headline": "Before you arrive: the heating and hot water in the building is being repaired by the building management.",
  "nextStep": "Expected to work again: Monday 30 November. We will tell you before your arrival whether it works again.",
  "timeWindow": { "until": "2026-11-30T07:00:00.000Z", "text": "Monday 30 November" }, "tips": [] }
```

## Open questions

1. **Compensation limits** are placeholders (GC ≤ 100 EUR, GX ≤ 500 EUR, above: senior + FinOps). Real numbers?
2. **Owner budget** for properties other than Lindenhof: we assume 300 EUR. Real budgets per owner?
3. **Who is "PM lead on duty"** on a weekend when the lead is off (people.json: Jonas Mon–Fri, Sophie on call)? We take the `lead` role from the authenticated actor.
4. **First-response SLA vs fix SLA.** We read "how fast" as time to first response + pickup. Should there also be a time-to-fix target per category?
5. **`impact.nightsAffected` / `severity`** come from extraction and drive the suggested compensation. Staff approve the amount, but should the extraction be allowed to set severity at all?
6. **Hotel vs move approver**: weekdays Guest Experience, otherwise PM lead (pages disagree, HOW_WE_WORK §10). Confirm with mentors.
7. **Building incident scope** is decided from config (`sharedBuildingSystems`). Should a single report in a shared-system building open an incident automatically, or only propose it?
8. **Double booking**: which booking moves? We suggest the one booked later; Central Ops decides.
9. **Early check-in** free or paid (HOW_WE_WORK §2 says pages disagree): not modelled; the action has no amount.
10. Should guests see proactive cases (e.g. lock battery) before staff told them? Today: only building incidents are visible immediately.
11. **Cleaning duration**: median of past departure cleanings per unit (Top 7: 213 min) vs. unit notes ("3h"). OK to trust the plan's history?
12. **Technician estimates** ("180 EUR call-out plus hours") are not structured; who enters the estimated amount that drives the owner-budget check?
13. **Voice/playbook integration**: should the bot send `ProposeAction` directly, or a higher-level intent the core maps to actions?
