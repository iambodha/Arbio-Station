# Encoded rules

Every rule the case core enforces, where it lives, and where it comes from. Links point to the
data pack (`arbio_data/`, read-only). When you change a rule, change the config/code **and**
this file, and add or adjust a test.

`HWW` = [HOW_WE_WORK.md](../../arbio_data/HOW_WE_WORK.md).

## Responsibility

| Rule | Where | Source |
|---|---|---|
| Guest Communication (`guest_comm_de_at`) is `guestOwnerTeam` of every guest-facing case; internal cases have `null`. | `decide.ts` (CaseOpened), `domain/enums.ts` `GUEST_OWNER_TEAM` | [HWW rules](../../arbio_data/HOW_WE_WORK.md#rules-that-hold-for-most-cases) "Hand over to a team, not a person … stays responsible for the guest" |
| Work is handed to a **team**: every subticket has exactly one internal `owningTeam`; external parties are `externalParty` and an internal team chases them. | `SubticketSchema` | same |
| Fix first: guest cases open with `owningTeam = guest_comm_de_at`; double bookings open with `central_ops`. A lead-approved learned owner for the category (`config.defaultOwnerByCategory`) wins. | `decide.ts`, `agent/learning.ts` `applyPolicy` | HWW rules "Fix first, compensate second"; README "Central Ops handles calendars"; Arbio feedback spec (learning) |
| The word "owner" means the apartment owner only (`propertyOwner`, `ownerConsents`). | naming | README "Who is who" |
| Building incidents are handled by the city's Property Management team (Berlin → `_de`, Vienna → `_at`). | `incidents/candidates.ts`, `config/teams.ts` `REGIONS` | README, [properties.json](../../arbio_data/data/properties.json) |

## How fast (SLA)

| Priority | Due | Where |
|---|---|---|
| urgent | 5 min (assumption: "at once" borrowed from §11.3 "first message within 5 minutes") | `config/index.ts` `sla` |
| high | 2 h | |
| medium | end of the responsible team's working day; reported outside its hours → end of its next working day | `core/sla.ts`, `core/availability.ts` |
| low | 24 h | |

Source: [HWW rules](../../arbio_data/HOW_WE_WORK.md#rules-that-hold-for-most-cases) "How fast".
**Interpretation:** a case's `dueAt` is a first-response SLA (the case left `open` and, for
guest reports, the guest got an answer). Subtickets have their own `dueAt` = by when the work is
done. `SlaDueSoon` fires 2/30/60/120 min before (urgent/high/medium/low), `SlaBreached` at due.
Clocks start at `reportedAt` (the guest's first message), not when we opened the case.

**Priority floors** (extraction cannot go below): safety → urgent; access → high;
heating/hot water → high, urgent with vulnerable guests; mould with vulnerable guests → high.
The extraction may raise priority on updates, never lower it; only staff may lower.

## Team availability

Hand-encoded from [people.json](../../arbio_data/data/people.json) in `config/teams.ts`
(`TEAM_AVAILABILITY`, verbatim source text kept next to each rule). "On call" takes urgent
and high work only.

| Team | Regular | On call |
|---|---|---|
| guest_comm_de_at | every day 07–23 | 23–07 (night phone) |
| property_management_de / _at | Mon–Fri 08–18 | nights and weekends (see disagreement D5) |
| guest_experience | Mon–Fri 09–18 | – |
| central_ops | Mon–Sat 08–20 | – |
| finops | Mon–Fri 09–17 | – |

Cleaners (`CLEANER_AVAILABILITY`): Olena every day except Wed, Ana Thu–Mon, Mirela every day
except Tue, Dario weekends.

**Routing when the right team is off duty** (`core/tick.ts`, `config.fallbackRoutes`):
Guest Experience off → Guest Communication decides compensation **within its own limit**;
anything above waits for Guest Experience and the core says until when (`ApproverUnavailable`).
Source: [HWW §5.4](../../arbio_data/HOW_WE_WORK.md#5-a-guest-asks-for-a-baby-cot-or-another-item) "On weekends Guest Communication decides".

## Closing

| Rule | Where | Source |
|---|---|---|
| A case closes only when the fix is **confirmed** and every reporting (or already informed) guest got a `resolution` notice after the confirmation. No open subtickets or child cases, no pending actions. | `domain/status.ts` `closeBlockers` | [HWW rules](../../arbio_data/HOW_WE_WORK.md#rules-that-hold-for-most-cases) "When a case is done" |
| A refund or compensation alone does not close a case. | same (no fix confirmation) | same |
| Moves close only when the **guest** confirms; no answer is not a yes. `ConfirmFix` by staff is rejected. | `needsGuestConfirmation` | [HWW §10.7](../../arbio_data/HOW_WE_WORK.md#10-a-guest-has-to-move-to-another-flat-also-for-double-bookings) |
| A finished job only **reports** a fix (`fix_reported`); a bot can never confirm one: a bot relaying "it works" (`GuestReportsFixed` from a bot) becomes `FixReported` + `fix_reported`, and the guest is asked in the app (`guestQuestionOf` → `confirm_fixed`); a bot relaying "yes, I move" records `GuestAnswered` only. Guest says still broken → reopen. | `decide.ts` `jobChange`, `guestReportsFixed`, `guestAnswers`, `ConfirmFix` staff-only | [HWW §7](../../arbio_data/HOW_WE_WORK.md#7-something-in-the-flat-is-broken) "the job is closed but the problem is still there" |
| Status is an explicit state machine; invalid transitions are typed errors. | `STATUS_TRANSITIONS` | task brief |
| Actions that can never run (`send_backup_key_code`, `resend_access_code`: code-release actions other than `release_backup_code`) do not block closing. | `NEVER_EXECUTABLE_ACTIONS`, `closeBlockers` | INTEGRATION_ANALYSIS §9.6 #9 |
| Nothing happens on a closed, cancelled or merged case: approve/reject/execute refuse terminal cases; disputes, notices, job changes and job links refuse cancelled and merged ones (`CASE_IS_TERMINAL`). | `decide-actions.ts` `terminalGuard`, `decide.ts` `over` | Step 5 §7.3 #8 |

## Actions, tiers and approvals

Config: `config/actions.ts` `ACTION_POLICY`. Tier and approver are computed by the core, never
taken from the caller.

- Bot/system: may execute `safe_auto`; may only **propose** `one_tap`; can never propose or execute `human_only`. Only staff approve. Once a person approved a `one_tap` action, the system may execute it (the tap is the human decision); `human_only` actions are executed by a person.
- Compensation and refunds follow the ladder (`COMPENSATION_LADDER`, **placeholders**): Guest Communication ≤ 100 EUR, Guest Experience ≤ 500 EUR, above: FinOps **and** a senior, two different people. Approving with a higher amount re-checks the ladder and escalates (`ApprovalRerouted`), but only for someone who may approve the action as it stands; anyone else is denied and nothing is rewritten (§9.6 #3). Source: [HWW rules](../../arbio_data/HOW_WE_WORK.md#rules-that-hold-for-most-cases) "Compensation".
- A review threat never changes the amount: `suggestCompensation` does not read `reviewThreat` or `demandedCompensation` (share of nightly rate per affected night: minor 20%, major 50%, severe 100%; assumption). Same source.
- Technician, equipment, field visits: approver = local Property Management. Source: [HWW §7.3](../../arbio_data/HOW_WE_WORK.md#7-something-in-the-flat-is-broken).
- Move to a free Arbio unit (`relocate_guest`): one tap for Guest Communication. Hotel (`book_hotel`): Guest Experience when on duty, otherwise the Property Management lead (weekends, evenings). Always first a free Arbio unit (same building same type → same building equal or better → same property → city; guests, beds and pets must fit), a hotel only if none is free. Source: [HWW §10.3](../../arbio_data/HOW_WE_WORK.md#10-a-guest-has-to-move-to-another-flat-also-for-double-bookings), Arbio feedback spec, decision D11.
- Late check-out: one tap for Guest Communication, but **human_only** when the moved cleaning cannot finish before a same-day check-in; the core suggests the latest check-out that adds no delay. Early check-in: human_only when the flat is not ready. Source: [HWW §1](../../arbio_data/HOW_WE_WORK.md#1-a-guest-asks-to-check-out-late), [§2](../../arbio_data/HOW_WE_WORK.md#2-a-guest-asks-to-check-in-early).
- Backup key codes and remote unlock are one tap for Guest Communication (security); a released code goes only to the verified guest (see "Access codes"). Source: [HWW §6](../../arbio_data/HOW_WE_WORK.md#6-a-guest-cannot-get-into-the-flat).
- Cancelling a reservation is human_only for Central Ops (platform penalties).
- Every policy decision, allowed or denied, is a `PolicyEvaluated` event.

- Extension (`extend_stay`): one tap for Guest Communication, but **human_only** when another booking overlaps the new nights (also after a lead promoted it to safe_auto). Source: [HWW §3](../../arbio_data/HOW_WE_WORK.md#3-a-guest-wants-to-stay-longer).

## Guest requests (app catalog)

| Rule | Where | Source |
|---|---|---|
| One request, one ticket (`detector: guest_request`, never a repair); asking for the same kind again while it is open lands on that ticket. | `agent/intents.ts` `openRequestTicketFor`, `priority/repair.ts` | [HWW §5](../../arbio_data/HOW_WE_WORK.md#5-a-guest-asks-for-a-baby-cot-or-another-item) "requests get lost" |
| The guest's instant answer (`RequestCheck`) comes from the same feasibility check as the proposal (`checkGuestRequest`). Guest text is templates only (`guest-view/requests.ts`). | `agent/intents.ts`, `guest-view/requests.ts` | AGENTIC_UX, guest view rule |
| Items: if the flat's equipment list has it (operational), tell the guest where; else a cleaning-partner task (Guest Communication owns it) plus a `deliver_item` job, by 18:00 today (2 h lead) or tomorrow, before check-in for arrivals. "Other" items: a person reads the guest's words (redacted internal note). | `config/requests.ts` `REQUEST_RULES` | [HWW §5](../../arbio_data/HOW_WE_WORK.md#5-a-guest-asks-for-a-baby-cot-or-another-item) |
| Parking: Station has no parking calendar, so a Guest Communication task to check, hold with the reservation number, payment link first, access only after payment. 0 spaces on site and no space with the flat → tell the guest and recommend the nearest garage. | `agent/intents.ts` `parkingRequest` | [HWW §4](../../arbio_data/HOW_WE_WORK.md#4-a-guest-asks-for-a-parking-space) |
| Extra cleaning: only on a day strictly between arrival and departure; nothing else planned in the flat that day → an `extra_cleaning` job (one tap); otherwise tell the guest. | `agent/intents.ts` `cleaningRequest` | cleaning plan |
| Station approves a feasible late check-out / early check-in / extension on its own only after a lead promoted that action type (learning: 3 unchanged confirmations at ≥ 90 %); anything that does not fit stays a card. | `requestRunsOnItsOwn`, `AUTONOMOUS_REQUEST_ACTIONS`, API `#applyOnItsOwn` | Arbio feedback spec (learning loop) |

## Owner consent

| Rule | Where | Source |
|---|---|---|
| Repairs above the owner's budget need written owner consent first; any change to the flat (e.g. new boiler) always does. | `resolveActionPolicy`, `ownerConsent` config | [HWW rules](../../arbio_data/HOW_WE_WORK.md#rules-that-hold-for-most-cases) "Owners", [§7.5](../../arbio_data/HOW_WE_WORK.md#7-something-in-the-flat-is-broken) |
| Lindenhof budget 300 EUR; **assumption:** every other property 300 EUR (`defaultBudgetEur`). | `config/index.ts` | [properties.json](../../arbio_data/data/properties.json) prp-0efd576848a5 notes |
| Only Property Management may request consent or record owner replies (or the owner mailbox as system). | `requestOwnerConsent`, `recordOwnerReply` | HWW rules "Owners talk only to Property Management" |
| Only `email` and `letter` count as written. A phone "yes" is recorded as an internal note and does not unlock spending. | `writtenChannels` | decision D4 |
| Actions needing consent can be approved but not executed until consent is granted (or overridden). | `executeAction` | task brief |
| PM lead override: only the Property Management lead, only urgent heating/water cases, only after 60 min without written answer, never for changes to the flat. A tick escalates at 60 min with a lead-only task. | `overrideOwnerConsent`, `ownerConsentEscalation` | [HWW §11.5](../../arbio_data/HOW_WE_WORK.md#11-a-building-emergency-at-night-or-on-a-weekend) "No plan within 60 minutes: the Property Management lead decides" |
| Safety and access fixes (smoke detector, lock, door) are never blocked waiting for consent; the policy note says to inform the owner afterwards. | `neverBlockCategories` | decision (product owner) |

## Building incidents (scope, merging)

| Rule | Where | Source |
|---|---|---|
| A unit case becomes a building incident when its building has a **shared system** for the category (config, not parsed prose). | `sharedBuildingSystems`, `assessBuildingScope` | [HWW §11.2](../../arbio_data/HOW_WE_WORK.md#11-a-building-emergency-at-night-or-on-a-weekend) |
| Shared systems: front building `bld-c4dd6b9eba2c` heating/hot water (HV Brandl); Kanalblick `bld-51c890fc63a9` building door/garage (access); Hofgarten `bld-9582c4544209` heating. Back building `bld-650cdd7b0c00` has none (own boilers). | `config/index.ts` | [properties.json](../../arbio_data/data/properties.json) building notes, [knowledge kne-354d3eb61abf](../../arbio_data/data/knowledge.json), units.json `technical.heating` |
| Merge only when units share the building AND the shared system AND the category matches, within 12 h. | `findIncidentCandidates`, `AttachChildCase` | task brief |
| The incident links every reservation in the building now or arriving within 24 h, each with its relation (`reporter`, `in_stay`, `arriving`). | `proposeBuildingIncident` | task brief |
| Building emergencies: first guest message within 5 min, update in-stay guests at least every 30 min (reminders repeat), no plan in 15 min → call again (task for Guest Communication), no plan in 60 min → PM lead decides (lead-only task). An expired ETA restarts the clock. | `tick.ts` `buildingEmergency` | [HWW §11.3–5](../../arbio_data/HOW_WE_WORK.md#11-a-building-emergency-at-night-or-on-a-weekend) |

## Detectors (cases found ahead of time)

| Detector | Rule | Source |
|---|---|---|
| `detectDoubleBookings` | Both reservations **paid**, same unit, overlapping. Case to Central Ops (high), tasks for Central Ops (calendar, replacement, cleanings), Guest Communication (contact) and Guest Experience (compensation). Warns 48 h before each arrival (platform cancellation penalty). Suggests moving the booking made later. **Replaces Guest Experience's daily manual check.** | [HWW §10.1, §10 "What often goes wrong"](../../arbio_data/HOW_WE_WORK.md#10-a-guest-has-to-move-to-another-flat-also-for-double-bookings) |
| `detectLowLockBatteries` | `vendor_b` lock, battery ≤ 20 % (assumption), arrival within 24 h. Task for local PM due at check-in. Flags conflicting backup key box codes. | README "Only vendor_b runs on batteries", [smart_locks.json](../../arbio_data/data/smart_locks.json) |
| `detectOutOfOrderEquipment` | `out_of_order` equipment with a guest in the flat or arriving within 72 h. High priority when an automatic reply told the guest it works. Links the open repair job. | [units.json](../../arbio_data/data/units.json) equipment |
| `detectCleaningConflicts` | Old departure cleaning after an extension; cleaner before the (late) check-out; flat not ready for a same-day arrival (cleaning duration = median of past jobs per unit, fallback 3 h, ready time rounded up to 15 min). | [HWW §1, §3, §9](../../arbio_data/HOW_WE_WORK.md#3-a-guest-wants-to-stay-longer) |
| `detectCleanerDayOff` | Cleaning job assigned to a cleaner on a day they do not work. Internal case for local PM. | [people.json](../../arbio_data/data/people.json) cleaners |

Proactive cases (except building incidents) stay invisible to guests until Guest
Communication told them (`guestVisibility: after_notice`), [HWW §10.4](../../arbio_data/HOW_WE_WORK.md#10-a-guest-has-to-move-to-another-flat-also-for-double-bookings) "holds the replacement before saying anything".

## Cleaning and repair plan

| Rule | Where | Source |
|---|---|---|
| A late check-out moves the departure cleaning together with the check-out time. | `planCleaningForReservationChange` | [HWW §1](../../arbio_data/HOW_WE_WORK.md#1-a-guest-asks-to-check-out-late) "What often goes wrong" |
| An extension moves the departure cleaning to the new day; if booked as a new reservation, the old cleaning is cancelled. | same | [HWW §3](../../arbio_data/HOW_WE_WORK.md#3-a-guest-wants-to-stay-longer) |
| Every change to the plan is an event in the plan **and** a `JobChangeRecorded` on every related case. | `InMemoryJobPlan`, `CaseService.rescheduleJob` / `markJobFinished` | task brief |
| Created jobs use the closest standard type (`departure_cleaning, extra_cleaning, repair, lock_batteries, deliver_item, inspection`). | `jobs/job.ts` | [HWW §7.2](../../arbio_data/HOW_WE_WORK.md#7-something-in-the-flat-is-broken) |

## Guest view

Templates only (en, de; other languages fall back to en), filled with a closed set of variables
(topic, time). Never internal notes, costs, staff or owner names, other guests' data. Tips are
hand-written from named knowledge entries (luggage Vienna `kne-ad1a1d43d3f8`, Lindenhof house
manual `kne-c8bca49063ac`, Hofgarten smoke detectors `kne-43feb2ed2cf0`, electric heater). Times
are shown honestly ("Monday 30 November" when only the day is known).

## Ownership and the ticket tree

| Rule | Where | Source |
|---|---|---|
| Tree: incident (building) → case (one guest problem) → subticket (one team's work). A building incident keeps one **live child case** per affected guest (Guest Communication); its fix confirms each child; a child closes when its guest is told; the incident closes last. | `case-service.ts`, `decide-tree.ts`, `domain/status.ts` | HWW §11.3–4 "updates the guest"; HWW rules "When a case is done" |
| A parent cannot close while a subticket or child case is open; `blockingChild` = the open child with the earliest due time. | `core/tree.ts`, `closeBlockers` | Arbio feedback spec "rollup" |
| Every ticket and subticket has **exactly one** `nextActor` (person, team, guest or external party) with a plain reason (precedence: `docs/specs/STATUS-lane-A.md`). | `core/tree.ts` | Arbio feedback spec "obvious ownership" |
| Only the owning team claims; a lead takes over from a colleague; only the assignee or a lead releases. | `decide-tree.ts` | Arbio feedback spec "Ownership model" |
| A handover is pending until the receiving team (or the named person, or a lead) accepts; escalated once to the team lead after 15 min. | `decide-tree.ts`, `tick.ts`, `config.handover` | Arbio feedback spec; HWW rules "Hand over to a team, not a person" |
| Shift end: assignees are asked to hand over 30 min before they go off duty (people.json hours). | `tick.ts`, `core/shift.ts`, `config.staff`, `config.shift` | HWW §11.6; people.json |
| Building emergency: escalations (15/60 min) on the incident, guest updates (5/30 min) on each child. | `tick.ts` `buildingEmergency` | HWW §11.3–5 |
| An agent or the system executing an approved action records the approving human (`approvedBy`). | `draft.ts`, `decide-actions.ts` | Arbio feedback spec "who did what (humans and AI)" |

## Building-aware priority and the agent loop

| Rule | Where | Source |
|---|---|---|
| A lockout (`access`) is never lowered by building-aware priority, and no assessment goes below the category floors (safety and vulnerable guests without heating stay urgent, access at least high). | `priority/repair.ts`, `decide.ts` ApplyPriorityAssessment | HWW §6, rules "How fast"; review finding |
| A repair (unit scope, major/severe flat problem) drops to low when a suitable free unit exists in the same building, then the same property; no free unit → urgent with a guest in the flat, high with an arrival within 24 h; empty flat → after the stay. Every assessment has reasons with sources. | `priority/assess.ts` | Arbio feedback spec; HWW §7.2, §10.3 |
| A replacement must fit guests, beds **and pets**, become empty within 24 h and stay free until check-out; the move happens after the departure cleaning. | `relocation/window.ts`, `relocation/replacement.ts`, `config.priority` | HWW §10.3 |
| Hold before telling, one option, say any downgrade (guest template `moveOffer`). | `agent/repair-proposals.ts`, `guest-view/templates.ts` | HWW §10.4–10.5 |
| Every occupancy change (new booking, cancellation, an executed move or extension) re-runs `assessPriority` for repairs in that building/property; each change is a `OccupancyChangeRecorded` event on the station stream. | `priority/occupancy.ts`; API `Station.#afterWrite` | Arbio feedback spec |
| Bots send intents, never actions; the guest's text is never copied into proposals. | `agent/intents.ts` | HWW §6; SECURITY.md |
| Proposals are recorded, never executed: a person decides on a card. Without a person only `safe_auto` actions run, and `one_tap` actions a person approved (once owner consent allows); never a code-sending action. The same proposal is not recorded twice while undecided. | API `Station.#autoExecute`, `#record`, `config/actions.ts` | Arbio feedback spec "human in charge" |
| A decision edit may change values, never a step's kind, ticket, action type, guest or template; an action is only ever for a guest of the case. | `agent/cards.ts`, `core/decide-actions.ts` | SECURITY.md (cross-guest access) |
| Free text is cleaned before it becomes an event, in **every** free-text field of every command (notes, reasons, outcomes, owner replies, warnings, subticket descriptions, action params, decision reasons, proactive and staff-created tickets): guest names (Unicode letter boundaries), emails, phones, numbers announced as a code ("code", "PIN", "key box", "Türcode", … within the sentence) or typed with `#`, and every pack secret. Years, postcodes and amounts stay. | `core/redact.ts` (in `decide`) | Arbio feedback spec "personal data … never copied into events"; §9.6 #8 |
| One problem, one ticket: a guest's report joins the open case for the same reservation and category (e.g. the proactive lock-battery case). | API `Station.#openOrUpdate` | Arbio feedback spec "obvious ownership" |
| Cards only for what the person may approve, most urgent first; a decision may only be made on a card in the person's own inbox, and the core re-checks authority. | `agent/cards.ts`; API `Station.decide` | Arbio feedback spec |
| Same correction 3× → rule suggestion; ≥ 90 % unchanged over ≥ 20 decisions → autonomy suggestion; only a lead approves or promotes; backup codes, remote unlock, refunds, cancellations, flat changes and owner contact never become automatic. | `agent/learning.ts`, `config.learning` | Arbio feedback spec |

## Access codes (Phase 4)

| Rule | Where | Source |
|---|---|---|
| A backup code is released only by `ReleaseBackupCode`: approved by a person (one tap, Guest Communication), to the verified guest of exactly that reservation (guest token), inside the booking window (arrival day 00:00 until check-out), when a code is valid now. `ExecuteAction` cannot release it. | `core/decide-access.ts`, `core/booking-window.ts` | Arbio feedback spec Phase 4; HWW §6.1 |
| When unit notes and knowledge disagree on the backup code (Studio 11, D1), nothing is released: a person checks on site. | `decide-access.ts` `findBackupCodeConflict` | D1 |
| Events record resource ids only (`AccessCodeReleased.resourceRef` = `slc-…`); the code is read from the data pack at response time and returned only to the guest. | `decide-access.ts`; API `Station.releaseBackupCode` | Arbio feedback spec "Never store access codes … in events"; SECURITY.md |

## API (integration)

| Rule | Where | Source |
|---|---|---|
| Intake is idempotent per `extractionId` / `intentId` / `eventId`; a second extraction of an open conversation updates the facts. | API `intake_log`, `Station` | CONTRACT.md |
| Read tables and `/stream` notices: a notice is published only after the projection is committed. | API `station/projector.ts` | Arbio feedback spec "live updates" |
| There is no demo mode: the product runs on the wall clock and starts with zero tickets. Situation replays exist only in tests (`test/scenarios/situation-script.ts`). | API `env.ts`, `station/runtime.ts` | docs/product/ARCHITECTURE.md §1 |
| Staff open tickets by hand (`OpenStaffCase`): idempotent per `requestId`, priority floors and SLA apply, origin `staff`, visible to the guest only after Guest Communication told them. | `decide.ts` `openStaffCase`, `CaseService.openStaffCase` | CONTRACTS.md §1 |
| The dedupe maps (extractionId, dedupeKey) are rebuilt from the event store, so a replayed extraction never opens a second case after a restart. | `CaseService` `#indexes` | §7.3 #9 |

## Where the pack's sources disagree, and what we chose

| # | Disagreement | Our choice |
|---|---|---|
| D1 | **Studio 11 backup key box code:** the unit notes (`units.json unt-04d1cfc2733a operationalInfo.notes`, "changed 10/2026?") and knowledge `kne-c0ef2ad3446e` give two different codes. | Neither: the lock detector flags the conflict (`conflicting_backup_codes`) and `ReleaseBackupCode` refuses (`backup_code_sources_disagree`); a person checks on site. |
| D2 | **Top 7 cleaning time:** unit notes "Cleaning takes 3h"; the last 4 finished cleanings have a median of **213 min** (139, 170, 256, 260). | Median of past jobs (fallback 3 h). With Dario at 12:00 the flat is ready ~15:33 → 15:45, after the 15:00 check-in. |
| D3 | **Top 7 cleaner:** unit notes "Cleaner Mirela usually starts 11:00"; the plan assigns Dario (job 31961140). | The plan wins: it is what cleaners work from. |
| D4 | **Owner consent channel:** properties.json Lindenhof "wants a call BEFORE any repair over 300 EUR"; HWW "consent in writing". | Written only (email/letter). A call is logged as a note. |
| D5 | **PM on call:** people.json gives weekend on-call only; HWW "Nights and weekends … Property Management on call for emergencies". | HWW: on call nights and weekends. |
| D6 | **Who checks double bookings:** HWW §10.1 Guest Experience daily; README Central Ops owns calendars. | Detector replaces the manual check; case to Central Ops; GX decides compensation. |
| D7 | **Kanalblick 1.2 router:** knowledge `kne-4ce8284acf81` (2025) says Vodafone Station / SSID `Kanalblick-12`; job 31906841 (15.11.2026) replaced it with a FRITZ!Box, network `KB12-5G`. The automatic reply used the old entry (S09). | Not modelled; knowledge entry is outdated. Candidate for a "knowledge older than the last repair" detector. |
| D8 | **Kanalblick building door code:** knowledge `kne-703be3faee5d` and Carlos's check-in message give the current code; emails.json (27.11) announces a new code from 01.12. | Not modelled (S05 note). Candidate detector: code change email vs. stays across the 1st. |
| D9 | **Kanalblick Loft washing machine:** units.json `out_of_order`; the automatic reply told Carlos there is a working one. | Out-of-order detector raises priority and adds an `update_guest_info` task. |
| D10 | **Early check-in** free or paid (HWW §2). | Not modelled: the action has no amount. Open question. |
| D11 | **Who agrees to a move** (HWW §10: may GC start before GX agrees?). | A move to a free Arbio unit (`relocate_guest`) is one tap for Guest Communication (Arbio feedback spec). A hotel (`book_hotel`): Guest Experience on weekdays, otherwise the PM lead. |
| D12 | **Front building hot water:** FAQ "let the water run for one minute" (used by the auto-reply); the owner forwarded HV Brandl's notice of central heating work Sat 08–16 (emails.json 27.11, not linked by id). | The incident records the email as the building management's plan (ETA 16:00). |
| D13 | **Repair "urgent" means the next day** (HWW §7.2) vs. SLA "urgent: at once". | Different clocks: SLA is the case response; a repair task/job has its own due date. |
| D14 | **Lindenhof pets:** unit notes "No pets in the whole Lindenhof"; the guest says Booking.com shows "pets on request" (S13). | Not modelled. |
| D15 | **Job status:** the plan only knows `not_started` / `finished`. | Our plan adds `cancelled` so removed cleanings stay visible. |

## Assumptions (change in config)

Compensation limits 100/500 EUR; compensation shares 20/50/100 %; default owner budget 300 EUR;
urgent = 5 min; lock battery threshold 20 %; lookaheads: lock 24 h, out-of-order 72 h,
double booking 14 days, cleaner day off 14 days, incident guests 24 h; incident merge window
12 h; "nearby" = same property; S01 technician estimate 340 EUR (180 call-out + 2 h × 80)
and Monday 160 EUR (scenario mapping only).
