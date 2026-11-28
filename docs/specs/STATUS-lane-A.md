# Lane A (core): status

Branch `lane-a`, based on `55eb55b` (step 0, frozen contract). Spec: Phase 1 "Ticket tree" and
"Ownership model" of [`arbio-feedback-plan.md`](arbio-feedback-plan.md).

**Tests:** 187 (packages/tickets 183, apps/api 4); baseline was 113. `pnpm check` is green at
every commit (typecheck + Biome + all tests).

## Done

| # | What | Where |
|---|---|---|
| 1 | **Subticket lifecycle.** `StartSubticket` (open/blocked → in_progress; a staff member of the owning team who starts unassigned work also claims it), `BlockSubticket` (→ blocked with `blockedBy`; the blocker must exist), automatic unblock (→ open) when the blocker resolves: written owner consent, PM-lead override, blocking subticket done/cancelled, blocking action executed/rejected, the external party answered. `CompleteSubticket` / `CancelSubticket` from any open status. Start/Block only by the owning team or the system (denial = `PolicyEvaluated`). Per-subticket SLA via tick (unchanged, also while blocked). needsLead rule unchanged; the lead's allowed decision is now also a `PolicyEvaluated`. Work drafted with `blockedBy` is born `blocked`. | `core/decide-tree.ts`, `core/blockers.ts`, `core/evolve.ts` |
| 2 | **Ownership** for root tickets and subtickets: `ClaimTicket`, `ReleaseTicket`, `HandOverTicket` (pending, `PendingHandover` id `hnd-…`, one at a time), `AcceptHandover`, `DeclineHandover`. Every decision (allowed and denied) is a `PolicyEvaluated` event; impossible commands are typed errors (`UNKNOWN_TICKET`, `SUBTICKET_NOT_OPEN`, `NO_PENDING_HANDOVER`, `HANDOVER_ALREADY_PENDING`, `CASE_IS_TERMINAL`, `VALIDATION_FAILED`). The deprecated `HandOverTask` now starts the same pending handover; tick's fallback routing requests a pending handover too. `TaskHandedOver` is no longer written (evolve still reads it). Guest Communication stays `guestOwnerTeam` throughout. | `core/decide-tree.ts`, `core/tick.ts` |
| 3 | **nextActor** derived after every event for every root ticket and subticket, always exactly one actor + plain reason + dueAt + ticketId (table below). Pure: only the state, no wall clock. | `core/tree.ts` |
| 4 | **Rollup**: a parent cannot close while a subticket or child case is open; `blockingChild` = open child (subticket or child case) with the earliest due time; incidents close automatically once fixed, every child case closed and every own subticket done. | `core/tree.ts`, `domain/status.ts`, `core/decide-tree.ts` (`autoClose`) |
| 5 | **tick**: (a) a handover not accepted within `config.handover.acceptWithinMinutes` → one `HandoverEscalated` to a lead of the target team (on-duty lead first, else any lead from `config.staff`, else the team); (b) **shift end**: an assignee going off duty within `config.shift.promptMinutesBefore` (or who went off duty less than that ago, for late ticks) → one `ShiftEndPrompted` per ticket and shift end. Idempotent via timer keys. Regular and on-call windows that touch are one shift (Marek 23:00–07:00, Sophie all weekend). | `core/tick.ts`, `core/shift.ts` |
| 6 | **Live child cases.** `escalateToBuildingIncident` attaches the reporter's case as a live child (`AttachChildCase` on the incident + `AttachToIncident` on the child) and opens a proactive child case (Guest Communication, `guestVisibility: always`, one `contact_guest` task) for every other affected guest (Daniel, `arriving`). A proactive child for a guest who later reports themselves is merged as a true duplicate. `CaseService` is the process manager: after every change to a child it writes `SyncChildTicket` (fresh `ChildRef`) on the incident; after every change to an incident it writes `SyncParentTicket` (fresh `ParentSummary`) on each live child. The incident's fix confirms each child (`FixConfirmed { by: 'parent_incident' }`); a child closes only when its own guest got a `resolution` notice; reopening the incident reopens children it had confirmed; while the incident waits on an external party, so do its children. Guest view of a child shows the incident's waiting reason and ETA (enums and times only). | `service/case-service.ts`, `core/decide-tree.ts`, `incidents/candidates.ts`, `guest-view/project.ts` |
| 7 | **approvedBy**: when a bot or the system executes an action a human approved, `PolicyEvaluated`, `ActionExecuted` and every consequence in the same decision (reservation change, ETA, status) carry that human's staffId (the last approver, i.e. who completed a two-person approval); system follow-ups in other commands (`create_job` → `JobLinked`, `JobChangeRecorded`) carry it too. | `core/draft.ts`, `core/decide-actions.ts`, `service/case-service.ts` |
| 8 | **Scenario S04 + S02** rewritten for live children, same meaning: building incident for `property_management_de`, waiting on the building management (HV Brandl); Sarah's case is a live child; Daniel's proactive child case warns him; the lock battery case is separate and proactive (bot sends the backup code after Marek's tap → `approvedBy: marek.nowak`); S01 is not attached. Ownership added: Sophie claims the incident, Lena claims Sarah's case, Sophie hands the building-management calls to Guest Communication (HOW_WE_WORK §11.4) and Lena accepts; shift ends: Lena → Tomás at 14:50 (accepted 15:00), Tomás → night phone at 22:45 (escalated at 23:00, Marek accepts at 23:05). S01, S05, S06, S08, S12 unchanged and green. | `test/scenarios/s04-s02.*` |

New test files: `subticket-lifecycle`, `ownership`, `next-actor`, `tick-ownership`,
`live-children`, `approved-by`, `lane-a-exports` (+ `test/actors.ts` with more staff actors).
Existing tests updated to the new semantics (same meaning): `case-lifecycle` (handover is
accepted before the team changes), `tick` (guest updates on the child, escalations on the
incident; fallback routing is a pending handover), `incidents` (a new report joins; the
proactive child for the same guest is merged), `step0-contract` (ownership no longer a stub).

## nextActor precedence

Root ticket (incident or case), first rule that applies:

| # | Situation | nextActor | reason (example) | dueAt | ticketId |
|---|---|---|---|---|---|
| 1 | closed / cancelled / merged | owning team | "Closed" | null | root |
| 2 | pending handover | receiver: named person, else target team; once escalated: the escalation target (lead or team) | "Accept or decline the handover from …: reason" | null | root |
| 3 | shift-end prompt for the current assignee | that person | "Shift ends 2026-11-28 15:00: hand this over to the next shift" | off-duty time | root |
| 4 | an action waits for approval | approver: `team` → that team (the assignee if the case belongs to that team); `team_lead` → that team ("the … lead must approve"); FinOps + senior → `finops` | "Approve or reject book technician (one_tap)" | null | root |
| 5 | an approved action waits for owner consent | open PM-lead decision task → its actor; consent not requested → PM team ("Ask the owner…"); else the owner (`external_party`, id `owner`), team = Property Management that chases | "Waiting for the owner's written consent…; the owner is away until …" | null | root (or the lead task) |
| 6 | `waiting_on_guest` | the guest (reservation id of the last question/offer, else the reporter); team = guest owner | "Waiting for the guest's answer" | null | root |
| 7 | `waiting_on_external` | party of the latest external report, chased by the team owning the matching contact task (else the owning team); a child case without own reports copies the incident's external party while the incident itself waits on it; else the party behind `waitingReason` | "Waiting for HV Brandl (expected …); guest comm de at chases" | ETA | root (incident for a copied wait) |
| 8 | `fix_reported` | case: Guest Communication (the assignee if GC owns it); incident: owning team | "Confirm with the guest that it works again" | null | root |
| 9 | `resolved_pending_guest_notice` | a guest not told yet → Guest Communication; else the blocking child; else owning team | "Tell the guest it is fixed (rsv-…)" | null | root / child |
| 10 | open child due earlier than the parent's own deadline (the first-response SLA while it is not met; none after) | that child's nextActor | child's reason | child's | the child (subticket or child case) |
| 11 | otherwise | assignee (person), else owning team | "Pick up the case and answer the guest" (open) / title | `dueAt` | root |

Subticket: done/cancelled → its team ("Done"/"Cancelled"); pending handover → receiver (or
escalation target); shift-end prompt → assignee; blocked → whom it waits for (owner consent →
owner chased by PM; external party → that party; another open subticket → that subticket's
owner, ticketId = blocker; a proposed action → its approver); else assignee, else owning team
(needsLead: "Only the … lead may decide: …"); dueAt = the subticket's due time.

## Assumptions and decisions (with reasons)

1. **Blocker in the reason string.** The frozen `SubticketStatusChanged` payload has no
   `blockedBy`. A move to `blocked` carries `blocked by <kind> "<json ref>": <text>` in
   `reason`; evolve decodes it (`core/blockers.ts`, round-trip tested). Proper field requested
   in NEEDS.
2. **Escalation entries in `Case.escalations`.** `ShiftEndPrompted` and `HandoverEscalated`
   need state for nextActor, and Case/Subticket have no fields for them. evolve records
   `{ step: 'shift_end:<staffId>', ref: ticketId, at: offDutyAt }` and
   `{ step: 'handover_escalated:<kind>:<id>', ref: handoverId }`. Shift-end entries are open
   prompts: they are dropped when the ticket changes hands (claim, release, accepted
   handover). Proper fields requested in NEEDS.
3. **Claim when someone else holds it:** only a lead of the owning team may take it over. No
   claim while a handover is pending (accept or decline first).
4. **Release:** the assignee, a lead of the owning team, or the system. Nothing to release = no-op.
5. **Handover:** by the owning team, the assignee or the system. Within one team it goes to a
   named colleague, or to "whoever takes the next shift" (no person) when someone holds it.
   A named person must be in the target team per `config.staff`; people not in the directory
   (demo accounts) are allowed. **Accept:** the target team; if a person was named, only that
   person or a lead of the team; the named person (else the accepter) becomes the assignee.
   **Decline:** any member of the target team, with a reason; the ticket stays where it was.
6. **Escalation target:** on-duty lead of the target team, else any lead (people.json has
   Jonas for PM Berlin, off on weekends), else the team (Guest Communication has no lead).
7. **Shift end:** regular and on-call hours both count as on duty; touching windows merge. A
   late tick (up to `promptMinutesBefore` after the end) still prompts. No prompt while a
   handover is pending. Staff not in `config.staff` are never prompted.
8. **Starting** unassigned work in your own team claims it (no separate policy event: the start
   was the checked decision). Start/Block denials use the policy subject `command` (no
   dedicated subjects in the frozen enum).
9. **Unblock goes to `open`** (not back to in_progress): the previous status is not stored.
10. **Every policy decision is an event**: ownership commands emit `PolicyEvaluated` for allowed
    decisions too, not only denials.
11. **Child case status mirrors the incident's external wait**: open/in_progress children
    without pending approvals move to `waiting_on_external` with the incident, and back to
    `in_progress` when the incident stops waiting (unless the child waits on its own party).
    Status `fix_reported` is not mirrored (only the confirmed fix propagates).
12. **Where the building-emergency rules live:** the 15/60-minute escalations (call again, PM
    lead decides) stay on the **incident** (building side). The 5/30-minute guest updates live
    on each **live child case** (Guest Communication owns that guest and records notices
    there); an incident without live children keeps them itself. A child counts as an
    emergency child while its incident's fix is not confirmed and its category is in
    `config.buildingEmergency.categories`.
13. **Guest notices for incidents are delegated**: an incident with live child cases has no
    `guest_not_told` blockers of its own; `open_child_cases` makes sure every guest was told
    on their own child. (ChildRef has no reservation ids, so delegation is all-or-nothing; see
    NEEDS.)
14. **Proactive child cases** get `guestVisibility: always` (like the incident they belong to),
    scope `reservation`, owner Guest Communication, title `<incident title>: guest arriving in
    <unit>`, no names. `proposeBuildingIncident` now only holds the building-side task
    (`contact_building_management`); guest tasks moved to the children.
15. **Duplicates:** a proactive child for a guest who then reports is merged
    (`MergeIntoIncident`, terminal `merged`) and the report becomes the live child.
    `mergeIntoIncident` remains for true duplicates only.
16. **Live children are not `openOrAttach` targets** (as merged children were not before), so
    a lock battery or cleaning proposal for Daniel opens or joins his own case, not the
    incident child.
17. **Sync loops:** `SyncChildTicket` / `SyncParentTicket` are no-ops when the copy is current
    (structural, key-order independent comparison); the service skips them too; a child copies
    the incident's nextActor only while the incident waits externally (then the incident's
    nextActor never comes from a child), so values converge; a depth guard (6 hops) protects
    against a bug. `tickAll` re-reads each case right before ticking it.
18. **approvedBy** = the last approval's staffId when the executor is a bot or the system;
    null when staff executes. Follow-up commands written by the service for that action carry
    it too.
19. **Ownership on terminal tickets** (and their subtickets) is a typed `CASE_IS_TERMINAL`.
20. `relocate_guest` was already one tap for Guest Communication in config (checked by S08);
    `book_hotel` keeps its duty-based approver.

## Not done / known limits

- `README.md`, `CONTRACT.md`, `RULES.md` are outside lane A's folders: rows to add are below
  (integration).
- No nextActor for an outstanding `GuestUpdateDue` (the reminder is an event; the child's
  nextActor stays its owner/the wait).
- A shift-end prompt stays while the same person keeps the ticket into their next shift (a new
  prompt replaces it at the next shift end).
- Delegating guest notices from an incident to its children is all-or-nothing (needs
  `ChildRef.reservationIds`, see NEEDS).
- No HTTP endpoints (lane C / integration).

## For integration

**New exports** (`src/exports/lane-a.ts`): `childCaseRef`, `parentSummaryOf`,
`hasLiveChildCases`, `shiftPromptFor`, `shiftEndStep`, `handoverEscalationStep`,
`dutyIntervals`, `isOnDuty`, `shiftEndToPrompt`, `type DutyInterval`, `encodeBlockReason`,
`decodeBlockReason`, `type SubticketBlocker`, `approvingHuman`, `proposeIncidentChildCase`,
`incidentChildKey`, `type IncidentLink`. The frozen step-0 names (`deriveNextActor`,
`deriveSubticketNextActor(t, c?)` (new optional parent argument), `deriveBlockingChild`,
`deriveChildren`, `subticketRef`, `isOpenSubticket`) keep their names.

**CaseService API changes**

- `escalateToBuildingIncident(caseId, actor)` → `Result<IncidentLink>` =
  `{ incident, child, proactiveChildIds }` (was `{ incident, child }` with the child merged).
  The child is live. Escalating an attached child again returns its incident.
- New `attachToIncident(childId, incidentId, actor)` → `{ incident, child }` (live child).
- `mergeIntoIncident` unchanged, for true duplicates only.
- Every applied command now runs the tree process manager (child ↔ parent syncs), and
  `tickAll` does too. The returned `case` is the state after the syncs.
- Behaviour: `HandOverTask` and tick routing create pending handovers; `proposeBuildingIncident`
  holds only the building-management task; completing/cancelling the last subticket or
  closing the last child case auto-closes a `resolved_pending_guest_notice` ticket.

**API/UI hints:** show `nextActor` on every ticket and subticket (it already names the
person/team/guest/external party and why); "my queue" = tickets whose nextActor is me or my
team; `pendingHandover` + `HandoverEscalated` drive accept/decline buttons and lead alerts;
`ShiftEndPrompted` is the "hand over now" notification.

**RULES.md rows to add** (source → rule):

| Rule | Where | Source |
|---|---|---|
| A handover is pending until the receiving team (or the named person / a lead) accepts; escalated to the team lead after 15 min. | `decide-tree.ts`, `tick.ts` `handoverEscalation`, `config.handover` | spec "Ownership model"; HWW rules "Hand over to a team, not a person" |
| Only the owning team claims; a lead takes over from a colleague; only the assignee or a lead releases. | `decide-tree.ts` | spec "Ownership model" |
| Shift end: assignees are asked to hand over 30 min before they go off duty (people.json hours). | `tick.ts` `shiftEnd`, `core/shift.ts`, `config.staff`, `config.shift` | HWW §11.6 "At the end of the night shift the case is … handed over"; people.json |
| A building incident keeps one live child case per affected guest (Guest Communication); its fix confirms each child; a child closes when its guest is told; the incident closes last. | `case-service.ts`, `decide-tree.ts`, `status.ts` | HWW §11.3–4 "updates the guest"; HWW rules "When a case is done" |
| Building emergency: escalations (15/60 min) on the incident, guest updates (5/30 min) on each child. | `tick.ts` `buildingEmergency` | HWW §11.3–5 |
| An agent/system executing an approved action records the approving human (`approvedBy`). | `draft.ts`, `decide-actions.ts` | spec "who did what (humans and AI)" |
