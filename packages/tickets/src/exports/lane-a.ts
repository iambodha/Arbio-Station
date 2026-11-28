/**
 * Extra public exports owned by lane-a (see docs/specs/LANES.md). Only lane-a edits this file.
 * Shared types and the step-0 surface are exported from src/index.ts and are frozen.
 */

/** Blocker codec: SubticketStatusChanged.reason carries the blocker until the payload has one. */
export {
  decodeBlockReason,
  encodeBlockReason,
  type SubticketBlocker,
} from '../core/blockers.js';
/** Who approved what a bot/system executes (stamped as approvedBy). */
export { approvingHuman } from '../core/decide-actions.js';
/** People's shifts from config.staff: merged duty intervals and the shift end to prompt for. */
export {
  type DutyInterval,
  dutyIntervals,
  isOnDuty,
  shiftEndToPrompt,
} from '../core/shift.js';
/** Ticket tree: summaries synced across streams, live children, escalation entries. */
export {
  childCaseRef,
  handoverEscalationStep,
  hasLiveChildCases,
  parentSummaryOf,
  shiftEndStep,
  shiftPromptFor,
} from '../core/tree.js';
/** Building incidents: one live child case per affected guest. */
export { incidentChildKey, proposeIncidentChildCase } from '../incidents/candidates.js';
export type { IncidentLink } from '../service/case-service.js';
