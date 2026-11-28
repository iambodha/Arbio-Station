# NEEDS resolution (integration)

How each frozen-file request from the lanes was resolved after the merge (A → B → C).

| Item | Request | Resolution |
|---|---|---|
| A1 | `SubticketStatusChanged.blockedBy` | **Done.** Optional field on the event; `BlockSubticket` writes it with a plain reason. evolve prefers the field and still decodes old reason-encoded streams. |
| A2 | `PendingHandover.escalatedTo` | **Done.** Set by evolve from `HandoverEscalated`; nextActor reads it (falls back to the escalation log for old streams). |
| A3 | Open shift-end prompt on tickets | **Done.** `shiftEndPrompt { assignee, offDutyAt }` on cases and subtickets, set by `ShiftEndPrompted`, cleared on claim, release and accepted handover. `Case.escalations` keeps the prompt as history only. |
| A4 | `ChildRef.reservationIds` | **Not changed (accepted).** Escalation gives every affected guest a live child case, so delegating "tell every guest" from the incident to its children is complete in practice. Revisit if partial delegation is ever needed. |
| A5 | Policy subjects `start_subticket`, `block_subticket` | **Done.** Start/Block denials use them. |
| A6 | Remove deprecated `HandOverTask` / `TaskHandedOver` | **Done.** No stored production streams exist yet. Use `HandOverTicket` (`ticketId` = subticket id). |
| A7 | `ParentSummary.isBuildingEmergency` | **Not changed (accepted).** `isEmergencyChild` (category + parent fix not confirmed) is enough. |
| A8 | Docs outside lane folders | Done in the integration docs (README, CONTRACT, RULES). |
| B1 | Config key for a learned default owner | **Done.** `CoreConfig.defaultOwnerByCategory` (empty by default), written by `applyPolicy`, used when a guest case opens. `defaultOwnerFor` stays as a helper. |
| B2 | Guest template for a move offer | **Done.** `moveOffer` + `moveOfferDowngrade` (en, de); move proposals use `moveOffer` (notice kind `offer`). |
| B3 | Pets in `findReplacementUnits` / `chooseTonightOption` | **Done.** Guests, beds and pets must fit (tested with S06's dog). |
| C1 | `ReservationIdSchema` not exported from the core | **Done.** Exported (with `UnitIdSchema`); `apps/api` re-exports the core schema instead of a copy. |
