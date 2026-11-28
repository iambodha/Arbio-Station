/**
 * Extra public exports owned by integration (see docs/specs/LANES.md). Only integration edits this file.
 * Shared types and the step-0 surface are exported from src/index.ts and are frozen.
 */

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
export { packSecretsOf, redactForEvent } from '../core/redact.js';
/** Demo script (Phase 3): what the outside world sends when situations.json plays out. */
export {
  DEMO_BOOTSTRAP,
  DEMO_ENABLED_CONDITIONALS,
  DEMO_EVENT_MAP,
  DEMO_SITUATIONS,
  type DemoIntake,
  type ExternalEventDraft,
} from '../demo/script.js';
/** Every backup key box code the pack states for a unit (never log or store them). */
export { backupKeyBoxCodes } from '../detectors/lock-battery.js';
/** Local date (YYYY-MM-DD) and time (HH:MM) shapes for API bodies. */
export { HourMinuteSchema, LocalDateSchema } from '../domain/common.js';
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
/** The pack's cleaning plan as Job values (planner and card inputs). */
export { jobFromRecord } from '../jobs/job.js';
