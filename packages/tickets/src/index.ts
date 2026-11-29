/**
 * @arbio-station/tickets: the case core. Pure domain, no HTTP, no database, no LLM.
 * See README.md for the API and CONTRACT.md for the shapes other teams depend on.
 *
 * Shared surface (FROZEN after step 0) is exported here. Each lane adds its own extra exports
 * only in its file under ./exports/ (see docs/specs/LANES.md), so merges never conflict.
 */

export {
  buildDecisionCards,
  type CardInput,
  type DecisionContext,
  decisionToCommands,
} from './agent/cards.js';
export {
  AUTONOMOUS_REQUEST_ACTIONS,
  checkGuestRequest,
  GUEST_REQUEST_DETECTOR,
  GUEST_REQUEST_KINDS,
  requestRunsOnItsOwn,
  mapIntent,
} from './agent/intents.js';
export {
  applyPolicy,
  computeAutonomyStats,
  decideLearning,
  detectRuleSuggestions,
  evolveLearning,
  initialLearningState,
  type LearningContext,
  replayLearning,
} from './agent/learning.js';
export {
  type Planner,
  type PlannerInput,
  type PlannerTrigger,
  validatePlannerOutput,
} from './agent/planner.js';
export { createRulePlanner } from './agent/rule-planner.js';
export {
  type BuildingViewInput,
  buildBuildingView,
  listBuildingViews,
} from './buildings/view.js';
export { type CompensationSuggestion, suggestCompensation } from './compensation/suggest.js';
export {
  ACTION_POLICY,
  type ActionPolicyRule,
  type ApproverRule,
  COMPENSATION_LADDER,
} from './config/actions.js';
export {
  CLEANER_AVAILABILITY,
  type CoreConfig,
  defaultConfig,
  REGIONS,
  STAFF_DIRECTORY,
  type StaffMember,
  TEAM_AVAILABILITY,
} from './config/index.js';
export type { TimeWindow } from './config/teams.js';
export {
  availabilityAt,
  canTakeWork,
  endOfWorkingDay,
  nextRegularStart,
} from './core/availability.js';
export type { DecideContext } from './core/context.js';
export { buildSubticket, type Decision as DecideResult, decide } from './core/decide.js';
export { evolve, replay } from './core/evolve.js';
export { approverForAmount, resolveActionPolicy } from './core/policy.js';
export { computeDueAt } from './core/sla.js';
export { type TickOptions, tick } from './core/tick.js';
export {
  deriveBlockingChild,
  deriveChildren,
  deriveNextActor,
  deriveSubticketNextActor,
  isOpenSubticket,
  subticketRef,
} from './core/tree.js';
export { createArbioDataSource, isActiveReservation } from './data/in-memory.js';
export { DataPackError, loadArbioDataSource, loadArbioPack } from './data/load.js';
export type { ArbioDataSource, ResolvedUnit, StayInWindow } from './data/source.js';
export { detectCleanerDayOff } from './detectors/cleaner-day-off.js';
export { detectCleaningConflicts } from './detectors/cleaning-conflict.js';
export { detectDoubleBookings } from './detectors/double-booking.js';
export { detectLowLockBatteries, findBackupCodeConflict } from './detectors/lock-battery.js';
export { detectOutOfOrderEquipment } from './detectors/out-of-order.js';
export * from './domain/agent.js';
export * from './domain/building.js';
export {
  type Action,
  ActionSchema,
  type Case,
  CaseSchema,
  type ExternalOutcome,
  ExternalOutcomeSchema,
  type ReservationChange,
  ReservationChangeSchema,
  type Subticket,
  SubticketSchema,
} from './domain/case.js';
export {
  type Command,
  type CommandInput,
  type CommandOf,
  CommandSchema,
  type CommandType,
} from './domain/commands.js';
export {
  type Actor,
  type ActorRef,
  ActorRefSchema,
  ActorSchema,
  type AffectedReservation,
  AffectedReservationSchema,
  type Approver,
  ApproverSchema,
  actorIdOf,
  actorRefOf,
  approverLabel,
  auditOf,
  type ExternalParty,
  ExternalPartySchema,
  IsoSchema,
  ReservationIdSchema,
  type StaffActor,
  SYSTEM_ACTOR,
  UnitIdSchema,
} from './domain/common.js';
export { type DomainEvent, DomainEventSchema, streamIdOf } from './domain/domain-event.js';
export * from './domain/drafts.js';
export * from './domain/enums.js';
export {
  type DomainError,
  type DomainErrorCode,
  domainError,
  isDomainError,
} from './domain/errors.js';
export {
  type CaseEvent,
  CaseEventSchema,
  type CaseEventType,
  type EventOf,
} from './domain/events.js';
export {
  type GuestCaseInput,
  type GuestCaseInputDraft,
  GuestCaseInputSchema,
} from './domain/guest-case.js';
export * from './domain/intent.js';
export * from './domain/learning.js';
export * from './domain/priority.js';
export * from './domain/request.js';
export { closeBlockers, STATUS_TRANSITIONS } from './domain/status.js';
export * from './domain/tree.js';
export * from './exports/integration.js';
export * from './exports/lane-a.js';
export * from './exports/lane-b.js';
export { type GuestView, toGuestView } from './guest-view/project.js';
export * from './guest-view/requests.js';
export { type GuestLanguage, TEMPLATES } from './guest-view/templates.js';
export { GUEST_TIPS, type GuestTip } from './guest-view/tips.js';
export {
  assessBuildingScope,
  type BuildingScopeAssessment,
  findIncidentCandidates,
  type IncidentCandidate,
  proposeBuildingIncident,
  sharedSystemFor,
} from './incidents/candidates.js';
export {
  assessArrivalReadiness,
  assessLateCheckout,
  estimateCleaningDuration,
  planCleaningForReservationChange,
} from './jobs/cleaning-rules.js';
export { type Job, JobSchema, type StandardJobType } from './jobs/job.js';
export {
  type CreateJobInput,
  InMemoryJobPlan,
  type JobPlan,
  type JobPlanEvent,
} from './jobs/job-plan.js';
export { type AssessPriorityOptions, assessPriority } from './priority/assess.js';
export {
  applyOccupancyChanges,
  type ReassessInput,
  reassessOnOccupancyChange,
} from './priority/occupancy.js';
export {
  chooseTonightOption,
  findReplacementUnits,
  type ReplacementCandidate,
  type TonightOption,
} from './relocation/replacement.js';
export { type CaseResult, CaseService, type CaseServiceDeps } from './service/case-service.js';
export {
  type EventStore,
  InMemoryEventStore,
  InMemoryLearningStore,
  type StoredEvent,
} from './service/event-store.js';
export {
  type IdGenerator,
  type IdPrefix,
  randomIdGenerator,
  SequentialIdGenerator,
} from './shared/ids.js';
export { err, ok, type Result } from './shared/result.js';
export { type Clock, SimulatedClock, systemClock } from './shared/time.js';
export {
  eventKey,
  type ReplayOptions,
  type ReplayReport,
  replaySituations,
  type SituationEvent,
  type SituationHandler,
  situationEvents,
} from './simulation/harness.js';
