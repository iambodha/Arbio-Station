# Lane B status: priority, buildings, agent

Branch `lane-b`. All work is in lane B's folders (`src/priority`, `src/buildings`, `src/agent`
except `planner.ts`, `src/relocation`, `src/compensation`, `src/exports/lane-b.ts`,
`test/priority`, `test/buildings`, `test/agent`, `test/scenarios/s07*`). No frozen file changed,
no dependency added. Frozen-file wishes: [`NEEDS-lane-B.md`](NEEDS-lane-B.md).

> **Base commit (orchestrator, please read).** The lane worktree branch was created from
> `70d2ad6` (before step 0). `lane-b` was reset to `ticket-system` (`55eb55b`, the step-0
> contract) before any work, so it merges onto `ticket-system` directly. The lane-a and lane-c
> worktrees were also created at `70d2ad6`; check their base before merging.

**Tests:** `pnpm check` green. `packages/tickets` 172 tests (109 before lane B, +63), `apps/api`
4. Total 176 (113 at the start).

## Done

| # | Item | Where | Tests |
|---|---|---|---|
| 1 | `assessPriority(ticket, data, now, opts)`: building-aware priority, reasons with sources, relocation candidate | `src/priority/assess.ts`, `repair.ts`, `text.ts`; `src/relocation/window.ts` | `test/priority/assess.test.ts` |
| 2 | `applyOccupancyChanges` overlay (new booking, cancellation, extension, relocation), `validateOccupancyChange`, `syntheticReservationId`, `reassessOnOccupancyChange` | `src/priority/occupancy.ts` | `test/priority/occupancy.test.ts` |
| 3 | S07 scenario: priority jumps when the 14:20 booking takes the last free unit | `test/scenarios/s07.mapping.ts`, `s07.test.ts` | 4 |
| 4 | `buildBuildingView`, `listBuildingViews` | `src/buildings/view.ts` | `test/buildings/view.test.ts` |
| 5 | `mapIntent` for every `IntentKind`, `intentFactCommands`, `newTicketOf` / `bindNewTicket` | `src/agent/intents.ts` | `test/agent/intents.test.ts` |
| 6 | `createRulePlanner()` (`rules@1`) for every `PlannerTrigger`; `guardPlanner` / `checkProposals` (LLM slot) | `src/agent/rule-planner.ts`, `guard.ts`, `repair-proposals.ts`, `proposal-kit.ts` | `test/agent/rule-planner.test.ts` |
| 7 | `buildDecisionCards` | `src/agent/cards.ts`, `redact.ts` | `test/agent/cards.test.ts` |
| 8 | `decisionToCommands`, `stepsToCommands`, `runDecision` | `src/agent/cards.ts`, `steps.ts`, `run-decision.ts` | `test/agent/cards.test.ts` |
| 9 | Learning: `computeAutonomyStats`, `detectRuleSuggestions`, `decideLearning`, `evolveLearning`, `replayLearning`, `applyPolicy`, `defaultOwnerFor`, `LearningService` over `InMemoryLearningStore` | `src/agent/learning.ts`, `learning-service.ts` | `test/agent/learning.test.ts`, `test/agent/loop.test.ts` |

## Not done / left for others

- `README.md`, `CONTRACT.md`, `RULES.md` are not lane B's files. Rows to copy into `RULES.md`
  are at the end of this file; the card/intent shapes for `CONTRACT.md` are the frozen schemas.
- `set_owner` proposal steps become `HandOverTicket`, which returns `NOT_IMPLEMENTED` until
  lane A lands. The rule planner never emits `set_owner` today.
- The building view shows each ticket's `nextActor` as the core derives it (step-0 version now;
  lane A's full rules after the merge). Nothing in lane B depends on the details.
- `chooseTonightOption` (used by lane A's detectors) still ignores pets; lane B's own search
  (`findRelocationOptions`) checks them (NEEDS-lane-B.md §3).
- No HTTP: lane C / integration expose cards (`GET /inbox`), decisions (`POST /decisions`),
  buildings and the learning commands.

## Assumptions and decisions (with reasons)

### What counts as a "repair" (`src/priority/repair.ts`)

An open `case` with scope `unit`, a unit id, a category that is a problem with the flat
(`heating_hot_water, water, power, access, safety, pests, cleaning, equipment, internet,
mould_damp`) and severity `major` or `severe`. Severity is the extraction's
`facts.impact.severity` when given (how bad *this* case is), else
`config.priority.severityByCategory`. Not repairs: building incidents (scope building/property,
handled by the incident logic), reservation-scope cases (stay changes, double bookings,
compensation, relocation …), minor problems, and planning tickets from detectors
(`cleaning_conflict, cleaner_day_off, lock_battery_low, double_booking, building_incident`):
moving a guest never fixes a schedule or a battery. Non-repairs keep their priority
(`not_a_repair` reason). Reason: the spec's rule is about "a broken shower … move the guest";
a move only helps when the flat itself is the problem.

### Priority rules (`assessPriority`)

| Situation (first match) | Priority | First reason code |
|---|---|---|
| Not a repair | unchanged | `not_a_repair` |
| Nobody in the flat now (with a night left) and nobody arriving within `arrivalSoonHours` (24 h) | severe → `medium`, major → `low` (HOW_WE_WORK §7.2 "less urgent means after the guest leaves") | `flat_empty` |
| Suitable free unit for the affected guest (guest in the flat, else the arriving guest) | `low` + `relocation` candidate | `free_unit_same_building` / `free_unit_same_property` |
| … but a guest is in the flat AND the next guest arrives within 24 h | `high` + candidate (the next guest still arrives in the broken flat) | `arrival_within_24h` |
| No suitable free unit, a guest is in the flat now | `urgent` | `no_free_unit` (names every blocked unit and booking) |
| No suitable free unit, a guest arrives within 24 h | `high` | `no_free_unit` |
| Category `safety` | never below its floor (`urgent`) | `safety_floor` |

- Only the safety floor is enforced (spec: "never below the safety floor for safety cases"; the
  core does the same in `ApplyPriorityAssessment`). A heating case with a free unit may go low:
  the move is what helps the guest.
- Remaining stay length: the relocation window ends at the guest's check-out; reasons say
  "n nights left". A guest leaving today (no night left) is not moved; the next arrival counts.
- Order of reasons: the decisive one first (`PriorityChanged.reason` uses it). Every reason has
  sources (`units.json`, `reservations.json`, `cleaning_and_repairs.json`, `HOW_WE_WORK.md §…`,
  `config`, `situations.json`, `event`). Texts use unit names, dates and head counts, never guest
  names. With a candidate, the reasons always include `hold_before_telling` (§10.4),
  `one_option` (§10.5) and `downgrade` (said clearly) or `no_downgrade`.
- Buildings with an open building incident are never offered (`avoidBuildingIds`; reassess and
  the planner pass them automatically).

### Suitable free unit and the "remaining nights" rule (`findRelocationOptions`)

- Order HOW_WE_WORK §10.3: same building + same type → same building, equal or better (same
  building needs at least as many bedrooms) → same property → (city, not used for priority:
  spec says "same building, then the same property").
- Fits: `maxOccupancy` and bed places ≥ guests, and `maxPetsAllowed` ≥ pets.
- **Window:** the unit must become empty within `config.priority.relocationStartWithinHours`
  (24 h) of now (for an arriving guest: of their check-in), i.e. now if it is empty, else when
  its current booking checks out, and stay free until the guest's check-out. The move-in time
  (`candidate.from`) is now when the unit is empty, else the unit's check-in time on that day
  (after the departure cleaning, whose job id is cited). The nights before the move are spent in
  the current flat. Boundary inclusive: S07's Top 12 empties Sun 10:00, exactly 24 h after the
  Sat 10:00 snapshot (09:59 → urgent, 10:00 → low; tested).
- Downgrade: fewer bedrooms or fewer bed places than the current flat → `downgrade: true` with a
  plain note ("1 bedroom(s) instead of 2").

### Occupancy changes

- `applyOccupancyChanges(data, changes)` wraps any `ArbioDataSource`; reservation queries see the
  changes (in order), everything else delegates. Invalid changes are skipped; call
  `validateOccupancyChange` first to get typed errors (`UNKNOWN_RESERVATION`, `UNKNOWN_UNIT`,
  `VALIDATION_FAILED`).
- Synthetic records (new bookings, the second half of a split relocation) have empty names,
  head count only, price 0, `synthetic: true`; ids from `syntheticReservationId(seed)` (FNV-1a,
  deterministic). A relocation from a later date splits the stay: old flat until `fromDate`,
  a continuation record in the new flat.
- `reassessOnOccupancyChange` returns `ApplyPriorityAssessment` (actor system) only for open
  repairs in the touched building or property **whose priority changes** (no-op commands are
  not returned). The change's own reason (`occupancy_new_booking`, …) is put first.

### S07

- The pack has no repair in Hofgarten: the scenario adds a guest-reported broken shower in
  Top 3 (Arjun, `impact: major, 2 nights`) at 09:30, plus Arjun's 08:05 extension case.
- The 14:20 booking: Top 12, 29.11–2.12, 2 guests, `airbnbOfficial`, `paymentState: paid`,
  language `en` (not in the text: assumptions), check-in/out times from the unit; id
  `syntheticReservationId('S07 2026-11-28T14:20')`.
- The 16:00 guest message starts with "If" but is a message, not a conditional event: enabled.
- Flow: intake → system applies the assessment (low) → rule planner proposes the move (recorded)
  → 14:20 overlay + reassess → `PriorityChanged low → urgent` (system) naming the booking →
  planner proposes "repair now" (urgent technician subticket, hotel as the alternative).

### Building view

- Building name: property name plus the units' building label when there is one
  ("Lindenhof front building"); the pack has no building names.
- Occupancy per night: a reservation occupies the night of `date` when
  `arrivalDate ≤ date < departureDate`; "now" uses check-in/out instants. `freeNow` = nobody in
  it now. Open tickets = open root tickets (incidents and cases) in the building, sorted by due
  time; subtickets appear through `nextActor`. `nextActors`: one entry per actor (kind + id),
  representative = that actor's most urgent ticket, reason "n open tickets waiting". Titles and
  reasons pass `redactText` (guest names, e-mails, phones, code-like numbers).

### Intents (`mapIntent`)

| Intent | Proposal (core resolves tiers/approvers) |
|---|---|
| reports_problem | contact_guest subticket + `received` message |
| requests_hotel / relocation | `chooseTonightOption`: `relocate_guest` (+ `bookingChange` message, hotel as alternative) or `book_hotel` |
| requests_compensation | `offer_compensation` from `compensationSuggestion` (impact only; params nights, nightlyRate, severity) or a `decide_compensation` subticket for Guest Experience |
| requests_late_checkout | `approve_late_checkout {reservationId, newCheckOutTime}`; when it does not fit: the latest time that adds no delay, the requested time as the alternative (human_only) |
| requests_early_checkin | `approve_early_checkin` when ready, else the honest ready time (`readyAt`) |
| requests_extension | `extend_stay` when the flat is free; else a contact subticket naming a free unit for the extra nights (new booking by hand, §3.3) or saying none is free |
| reports_fixed / still_broken / confirms_move / declines_move | need a ticket; follow-ups (closing message; PM re-check; block calendar, cleanings, new check-in details by hand; agree how to continue). The guest's statement itself: `intentFactCommands` (GuestReportsFixed / StillBroken / GuestAnswers as the bot) |
| needs_backup_access | inside the booking window (arrival day 00:00 until check-out): `release_backup_code {reservationId}` only, `remote_unlock` alternative, a flag when key box codes disagree (no values); outside: a call-back subticket |
| asks_question | contact subticket + `received` |

The guest's own text (`details.text`) is never copied. Without a ticket the proposal starts with
`open_ticket` and later steps use `NEW_TICKET_REF` (`'new'`); integration opens it
(`newTicketOf`, e.g. `CaseService.openProactive` as the bot) and records `bindNewTicket(p, id)`.
Typed errors: `VALIDATION_FAILED`, `UNKNOWN_RESERVATION`, `UNKNOWN_TICKET`,
`RESERVATION_NOT_IN_CASE` (another guest's ticket).

### Rule planner and the LLM slot

| Trigger | Proposals |
|---|---|
| intent | `mapIntent` |
| guest_case | building-aware repair plan (move, or repair now) + one proposal per guest request (via mapIntent, never two moves) + a first answer when nothing else applies |
| external_event | new booking / cancellation → occupancy plan; technician options/quote → `book_technician` with the amount; fixed → ask the guest to confirm; spare part → tell the guest; no answer from building management → call again; no fix → repair plan |
| occupancy_change | per open repair in the building/property: move when a unit frees up, repair now when it is gone (no duplicates while one is pending) |
| detector_sweep | one `open_ticket` proposal per new detector dedupe key; repair plans for priority drift |

The rule planner's output also goes through `validatePlannerOutput`. An LLM planner implements
the same port and is wrapped in `guardPlanner`: contract parse, ticket exists, steps stay on that
ticket, messages and actions only for that ticket's reservations, templates only, text redacted,
errors → `[]`.

### Decision cards

- Proposal cards: undecided proposals; approver = the strictest action step's resolved approver
  (`resolveActionPolicy`), or the ticket's owning team when no step needs one. Action cards:
  `state: proposed`, not `safe_auto`. Shown when `approvalCoverage(viewer, approver) !== 'none'`;
  a finops/senior half already given by the viewer hides it for them.
- **Order:** priority (urgent first), then deadline (`ticket.dueAt` or an earlier future warning
  deadline; none last), then creation time, then id.
- Summary is exactly two lines (priority · flat · title / what this card is about). Free text
  from outside (titles, action reasons, proposal text) is redacted.
- Guest messages are `RecordGuestNotified` with a template key from
  `GUEST_MESSAGE_TEMPLATES` (existing guest-view keys; `bookingChange` is the move offer).

### Decisions (`decisionToCommands`, `runDecision`)

| Card | Outcome | Commands (after `RecordDecision`) | `correction` |
|---|---|---|---|
| action | confirm | `ApproveAction` | null |
| action | edit `amountEur` | `ApproveAction {amountEur}` (core re-checks the ladder) | `compensation_share:<severity>` (+ derived `share` edit) or `amount` |
| action | edit `params.x` | `RejectAction` + `ProposeAction` with edited params | `x` |
| action | reject / alternative `reject` | `RejectAction {reason}` | `rejected` |
| proposal | confirm | the recommended steps | null |
| proposal | choose_alternative | that option's steps | `alternative:<id>` |
| proposal | edit `steps.i.…` | edited steps, re-validated with `ProposalStepSchema` | as above, `owner:<category>`, `priority:<category>` |
| proposal | reject | none | `rejected` |

- `from` values must match (stale cards are `INVALID_DECISION`). The core still decides: a
  Guest Communication member confirming a Guest Experience card gets the decision recorded and
  a `PolicyEvaluated {allowed: false, rule: outside_team_authority}` (tested).
- `runDecision(executor, decision, card, ctx)` runs the commands through `CaseService.execute`
  and, right after each `ProposeAction`, approves it when the decider fully covers its approver
  (read and confirm = one tap; the move is approved before the guest message).

### Learning

- Stream `policy`; `LearningState.version` = number of events. Envelopes: `eventId policy:<seq>`,
  `auditOf(actor)`, `approvedBy` = the lead on decided/promoted/published events.
- Stats: `proposals` = decisions seen for the type; edited includes `choose_alternative`;
  rate = accepted unchanged / decisions.
- Rule suggestion: same (actionType, correction, value) on `edit` decisions ≥
  `ruleSuggestionThreshold` (3), inclusive, only when it maps to a `ConfigChange`
  (compensation share, default owner, priority floor above `low`); never twice per pattern.
- Autonomy suggestion: decisions ≥ `autonomyMinDecisions` (20) and rate ≥
  `autonomyAcceptanceThreshold` (0.9), both inclusive; not while one is pending, not for types
  already `safe_auto` or in `NEVER_AUTO_ACTION_TYPES` (backup codes, remote unlock, refund,
  cancellation, change to the flat, contacting the owner); after a dismissal only after another
  full window of decisions.
- Lead = staff with role `lead` (any team). Non-leads → `LearningPolicyEvaluated {allowed:
  false, rule: lead_only}`; promotion of `human_only` or never-auto types → `never_auto`.
  Allowed lead decisions are also recorded (`allowed: true`).
- `applyPolicy` applies versions in version order; a learned priority floor only raises;
  `default_owner` has no config key (NEEDS §1, `defaultOwnerFor`).

## What integration must know

1. **Exports:** everything above is in `src/index.ts` (frozen names) or
   `src/exports/lane-b.ts`: `findRelocationOptions`, `affectedStays`, `isRepair` /
   `checkRepair` / `REPAIR_CATEGORIES`, `syntheticReservationId`, `validateOccupancyChange`,
   `occupancyChangeReason`, `buildingsWithOpenIncidents`, `buildingName`, `intentFactCommands`,
   `newTicketOf`, `bindNewTicket`, `rootTicketOf`, `guardPlanner`, `checkProposals`,
   `stepsToCommands`, `runDecision`, `ACTION_LABEL`, card id helpers, `LearningService`,
   `defaultOwnerFor`, `NEVER_AUTO_ACTION_TYPES`, `redactText`, `compensationSuggestion`,
   proposal kit constants (`NEW_TICKET_REF`, `GUEST_MESSAGE_TEMPLATES`, `RULE_PLANNER_ID`).
2. **Occupancy changes** (`POST /intake/external-event` kind `new_booking` / `cancellation`, or a
   staff extension/move): keep the list of changes (e.g. in their own table/stream);
   `data = applyOccupancyChanges(packData, changes)`; then
   `for (cmd of reassessOnOccupancyChange({ change, tickets, data, jobs, now })) service.execute(cmd)`;
   then `createRulePlanner().plan({ trigger: { kind: 'occupancy_change', change }, data, … })`
   and `RecordProposal` (bot) on each `proposal.ticketId`. Use the same overlaid `data` for
   building views, cards and intents. `CaseService` itself keeps the pack (the
   `ApplyPriorityAssessment` handler does not read occupancy).
3. **Cards and decisions:** `GET /inbox` = `buildDecisionCards({ tickets, viewer, data, now })`.
   `POST /decisions` = find the card by id in the viewer's (or an authority-free rebuild of)
   cards, fill `id`, `decidedBy`, `decidedAt`, then
   `runDecision(service, decision, card, { tickets, actor, ids, now })`. Several cards = several
   calls. After success, copy each new `DecisionRecorded` into learning:
   `learning.execute({ type: 'ObserveDecision', actor: SYSTEM_ACTOR, decision })`.
4. **Intents:** `mapIntent(intent, plannerInput)` → typed error or proposal; apply
   `intentFactCommands` first when the intent is a guest statement; if `newTicketOf(p)`, open it
   (bot) and record `bindNewTicket(p, id)`, else `RecordProposal` on `p.ticketId`.
5. **Learning:** `new LearningService({ store, clock, ids, config })`; approved policy versions
   → `await learning.policy()` is the `CoreConfig` to pass to `CaseService`, the planner and
   cards (versioned config). Lead endpoints map 1:1 to `LearningCommand`s.
6. **LLM planner:** implement `Planner`, wrap with `guardPlanner`, never put codes or personal
   data into its context (resource ids and guest-safe facts only).

## Rows for RULES.md (integration copies them)

| Rule | Where | Source |
|---|---|---|
| A repair (unit-scope, major/severe flat problem) drops to low when a suitable free unit exists in the same building, then the same property; no free unit → urgent with a guest in the flat, high with an arrival within 24 h; empty flat → after the stay | `priority/assess.ts` | Arbio feedback spec; HWW §7.2, §10.3 |
| A replacement must fit guests, beds and pets, become empty within 24 h and stay free until check-out; move after the departure cleaning | `relocation/window.ts`, `config.priority` | HWW §10.3 |
| Hold before telling, one option, say any downgrade | `agent/repair-proposals.ts` reasons and step order | HWW §10.4–10.5 |
| Every occupancy change re-runs assessPriority for repairs in that building/property | `priority/occupancy.ts` | Arbio feedback spec |
| Bots send intents; the guest's text is never copied; backup codes only inside the booking window, never in a proposal | `agent/intents.ts` | HWW §6, SECURITY |
| Cards only for what the person may approve; most urgent first | `agent/cards.ts` | Arbio feedback spec |
| Same correction 3× → rule suggestion; ≥ 90 % unchanged over ≥ 20 decisions → autonomy suggestion; only a lead approves or promotes; security types never auto | `agent/learning.ts`, `config.learning` | Arbio feedback spec |
