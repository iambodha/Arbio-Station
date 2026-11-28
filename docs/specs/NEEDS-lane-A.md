# Lane A: changes needed in frozen files

None of these block lane A: each has a workaround in lane A's folders (noted per item). They
make the workarounds unnecessary. All are additive except item 6.

## 1. `SubticketStatusChanged.payload.blockedBy` (domain/events.ts)

**Why:** a move to `blocked` must say what blocks the subticket; the payload only has
`subticketId, from, to, reason`.
**Change:**

```ts
ev('SubticketStatusChanged', z.object({
  subticketId: z.string(),
  from: SubticketStatusSchema,
  to: SubticketStatusSchema,
  reason: z.string(),
  /** Set when `to` is 'blocked'. */
  blockedBy: SubticketBlockerSchema.nullable().optional(),
})),
```

**Workaround now:** the blocker is encoded in `reason` as
`blocked by <kind> "<json ref>": <text>` (`core/blockers.ts`); evolve decodes it. Once the
field exists, evolve should prefer it and fall back to decoding for old events.

## 2. `PendingHandover.escalatedTo` (domain/tree.ts)

**Why:** after `HandoverEscalated`, nextActor must name whom it was escalated to.
**Change:** `escalatedTo: NextActorSchema.nullable()` next to `escalatedAt` (set by evolve
from `HandoverEscalated.payload.escalatedTo`).
**Workaround now:** evolve appends `{ step: 'handover_escalated:<kind>:<id>', ref: handoverId }`
to `Case.escalations`; `core/tree.ts` parses it.

## 3. Open shift-end prompt on tickets (domain/case.ts)

**Why:** nextActor must ask the assignee to hand over after `ShiftEndPrompted`.
**Change:** on `CaseSchema` and `SubticketSchema`:
`shiftEndPrompt: z.object({ assignee: z.string(), offDutyAt: IsoSchema }).nullable()`,
cleared on claim, release and accepted handover.
**Workaround now:** `Case.escalations` entries `{ step: 'shift_end:<staffId>', ref: ticketId,
at: offDutyAt }`, dropped when the ticket changes hands.

## 4. `ChildRef.reservationIds` (domain/tree.ts)

**Why:** an incident delegates "tell every guest" to its live child cases; without knowing which
reservations each child covers, the delegation is all-or-nothing.
**Change:** `reservationIds: z.array(ReservationIdSchema)` on `ChildRefSchema` (empty for
subtickets).
**Workaround now:** an incident with at least one live (non-merged) child case has no
`guest_not_told` blockers of its own (`domain/status.ts`); escalation gives every affected
guest a child case, so coverage is complete in practice.

## 5. Policy subjects `start_subticket`, `block_subticket` (domain/events.ts `PolicySubjectSchema`)

**Why:** denials of Start/Block are recorded with the generic subject `command`.
**Change:** add both values to the enum.

## 6. Remove the deprecated immediate handover (domain/commands.ts, domain/events.ts)

**What:** `HandOverTask` (command) and `TaskHandedOver` (event).
**Status:** lane A no longer writes `TaskHandedOver`; `HandOverTask` is mapped to the pending
handover flow (`HandoverRequested`); tick routing uses `HandoverRequested` too. evolve still
applies `TaskHandedOver` so old streams replay.
**Change:** once stored streams are migrated (or none exist in production), remove both from
the unions and from `ALLOWED_SOURCES` / evolve. Breaking for anyone still sending
`HandOverTask`: use `HandOverTicket` (`ticketId` = subticket id).

## 7. `ParentSummary.isBuildingEmergency` (domain/tree.ts), optional

**Why:** a child case decides whether it runs the 30-minute guest updates from its category and
its parent's fix state; the parent's own flag would be clearer.
**Change:** `isBuildingEmergency: z.boolean()` on `ParentSummarySchema`.
**Workaround now:** `isEmergencyChild` in `core/tick.ts` (category in
`config.buildingEmergency.categories`, parent fix not confirmed).

## 8. Docs outside lane folders (packages/tickets README.md, CONTRACT.md, RULES.md)

Rows and API notes are listed in `STATUS-lane-A.md` ("For integration"). `DomainErrorCode`
`NOT_IMPLEMENTED` is no longer returned by lane A (keep it for other stubs or remove it).
