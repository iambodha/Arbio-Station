/**
 * @arbio-station/tickets: the case core. Pure domain, no HTTP, no database, no LLM.
 * See README.md for the API and CONTRACT.md for the shapes other teams depend on.
 * Exports are sorted by module path (Biome): config, core, data, domain, jobs, service, shared.
 */

export { type CompensationSuggestion, suggestCompensation } from './compensation/suggest.js';
export { ACTION_POLICY, COMPENSATION_LADDER } from './config/actions.js';
export { type CoreConfig, defaultConfig } from './config/index.js';
export { CLEANER_AVAILABILITY, REGIONS, TEAM_AVAILABILITY } from './config/teams.js';
export { availabilityAt, endOfWorkingDay, nextRegularStart } from './core/availability.js';
export type { DecideContext } from './core/context.js';
export { type Decision, decide } from './core/decide.js';
export { evolve, replay } from './core/evolve.js';
export { approverForAmount, resolveActionPolicy } from './core/policy.js';
export { computeDueAt } from './core/sla.js';
export { type TickOptions, tick } from './core/tick.js';
export { createArbioDataSource } from './data/in-memory.js';
export { DataPackError, loadArbioDataSource, loadArbioPack } from './data/load.js';
export type { ArbioDataSource, ResolvedUnit, StayInWindow } from './data/source.js';
export { detectCleanerDayOff } from './detectors/cleaner-day-off.js';
export { detectCleaningConflicts } from './detectors/cleaning-conflict.js';
export { detectDoubleBookings } from './detectors/double-booking.js';
export { detectLowLockBatteries, findBackupCodeConflict } from './detectors/lock-battery.js';
export { detectOutOfOrderEquipment } from './detectors/out-of-order.js';
export {
  type Action,
  ActionSchema,
  type AffectedReservation,
  type Case,
  CaseSchema,
  type ExternalOutcome,
  type ReservationChange,
  ReservationChangeSchema,
  type Task,
  TaskSchema,
} from './domain/case.js';
export {
  type Command,
  type CommandInput,
  CommandSchema,
  type ProposedCase,
  ProposedCaseSchema,
  type TaskDraft,
} from './domain/commands.js';
export {
  type Actor,
  ActorSchema,
  type Approver,
  ApproverSchema,
  approverLabel,
  type ExternalParty,
  ExternalPartySchema,
  type StaffActor,
} from './domain/common.js';
export * from './domain/enums.js';
export { type DomainError, type DomainErrorCode, isDomainError } from './domain/errors.js';
export { type CaseEvent, CaseEventSchema, type CaseEventType } from './domain/events.js';
export {
  type GuestCaseInput,
  type GuestCaseInputDraft,
  GuestCaseInputSchema,
} from './domain/guest-case.js';
export { closeBlockers, STATUS_TRANSITIONS } from './domain/status.js';
export { type GuestView, toGuestView } from './guest-view/project.js';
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
export {
  chooseTonightOption,
  findReplacementUnits,
  type ReplacementCandidate,
  type TonightOption,
} from './relocation/replacement.js';
export { CaseService, type CaseServiceDeps } from './service/case-service.js';
export { type EventStore, InMemoryEventStore } from './service/event-store.js';
export { type IdGenerator, randomIdGenerator, SequentialIdGenerator } from './shared/ids.js';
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
