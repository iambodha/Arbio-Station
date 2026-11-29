/**
 * Extra public exports owned by integration (see docs/specs/LANES.md). Only integration edits this file.
 * Shared types and the step-0 surface are exported from src/index.ts and are frozen.
 */

/** Actions that can never run (they never block closing). */
export { NEVER_EXECUTABLE_ACTIONS } from '../config/actions.js';
/** Phase 4: the backup-code gate (pure) and the actions that hand out codes. */
export {
  type BackupAccessGate,
  backupAccessGate,
  CODE_RELEASE_ACTIONS,
  type ReleaseRef,
} from '../core/decide-access.js';
/** Whether an action's owner consent is satisfied (granted, overridden or not needed). */
export { isConsentSatisfied } from '../core/queries.js';
/** Redaction for text that becomes an event (names, contacts, codes, every pack secret). */
/** Free-text redaction for read models (names, contacts, announced codes). */
export { packSecretsOf, redactForEvent, redactText } from '../core/redact.js';
/** The read-only PMS adapter (v1: JSON files of arbio_data/data). */
export { createJsonPmsAdapter, type PmsAdapter } from '../data/pms.js';
/** Every backup key box code the pack states for a unit (never log or store them). */
export { backupKeyBoxCodes } from '../detectors/lock-battery.js';
/** Local date (YYYY-MM-DD) and time (HH:MM) shapes for API bodies. */
export { HourMinuteSchema, LocalDateSchema } from '../domain/common.js';
/** Staff-created tickets and notification attempts (API). */
export {
  type NotificationAttempt,
  NotificationAttemptSchema,
  type StaffCaseInput,
  StaffCaseInputSchema,
} from '../domain/staff-case.js';
/** The station stream: guest links, guest intents, occupancy and cleaning-plan changes. */
export {
  STATION_STREAM_ID,
  type StationEvent,
  StationEventSchema,
  type StationEventType,
  stationEvent,
} from '../domain/station.js';
/** Status helpers the API needs to filter open tickets. */
export { isTerminal } from '../domain/status.js';
/** Guest-facing templates and the guest view's question (confirm a fix / a move). */
export { guestQuestionOf } from '../guest-view/question.js';
/** Cleaning and repair plan changes, as persisted by the API. */
/** The pack's cleaning plan as Job values (planner and card inputs). */
export { JobPlanEventSchema, jobFromRecord } from '../jobs/job.js';
