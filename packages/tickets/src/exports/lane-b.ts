/**
 * Extra public exports owned by lane-b (see docs/specs/LANES.md). Only lane-b edits this file.
 * Shared types and the step-0 surface are exported from src/index.ts and are frozen.
 * How they fit together: docs/specs/STATUS-lane-B.md ("What integration must know").
 */

export { ACTION_LABEL, actionCardId, proposalCardId } from '../agent/cards.js';
export { checkProposals, type GuardReport, guardPlanner } from '../agent/guard.js';
export {
  bindNewTicket,
  insideBookingWindow,
  intentFactCommands,
  type MapIntentOptions,
  newTicketOf,
  rootTicketOf,
} from '../agent/intents.js';
export {
  changeForCorrection,
  correctionValue,
  defaultOwnerFor,
  NEVER_AUTO_ACTION_TYPES,
} from '../agent/learning.js';
export { LearningService, type LearningServiceDeps } from '../agent/learning-service.js';
export {
  buildProposal,
  GUEST_MESSAGE_TEMPLATES,
  type GuestMessageTemplate,
  NEW_TICKET_REF,
  NOTICE_KIND,
  RULE_PLANNER_ID,
  sourcesOf,
} from '../agent/proposal-kit.js';
export {
  ACTION_GERUND,
  actionSentence,
  autonomySuggestionPlain,
  basedOnOf,
  cleanText,
  fillGuest,
  type PlainCard,
  type PlainContext,
  PROBLEM_NOUN,
  plainAction,
  plainProposal,
  policyChangePlain,
  ruleSuggestionPlain,
  stepSentence,
  stepsSentence,
  suggestedByOf,
  TEAM_LABEL,
} from '../agent/plain.js';
export { guestNamesOf, redactText } from '../agent/redact.js';
export {
  escalationProposal,
  type RepairProposalInput,
  relocationProposal,
  relocationSubject,
} from '../agent/repair-proposals.js';
export { type CommandExecutor, type DecisionRun, runDecision } from '../agent/run-decision.js';
export { type StepContext, stepsToCommands } from '../agent/steps.js';
export { buildingName } from '../buildings/view.js';
export { type CompensationDetail, compensationSuggestion } from '../compensation/suggest.js';
export { type AffectedStays, affectedStays } from '../priority/assess.js';
export {
  buildingsWithOpenIncidents,
  occupancyChangeReason,
  syntheticReservationId,
  syntheticReservationRecord,
  unitsTouchedBy,
  validateOccupancyChange,
} from '../priority/occupancy.js';
export {
  checkRepair,
  isRepair,
  NON_REPAIR_DETECTORS,
  REPAIR_CATEGORIES,
  type RepairCheck,
  severityOf,
} from '../priority/repair.js';
export { replacementTierOf, sleepingPlaces } from '../relocation/replacement.js';
export {
  findRelocationOptions,
  type RelocationOption,
  type RelocationSearch,
} from '../relocation/window.js';
