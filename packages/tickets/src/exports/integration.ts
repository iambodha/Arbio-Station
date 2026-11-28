/**
 * Extra public exports owned by integration (see docs/specs/LANES.md). Only integration edits this file.
 * Shared types and the step-0 surface are exported from src/index.ts and are frozen.
 */

/** Demo script (Phase 3): what the outside world sends when situations.json plays out. */
export {
  DEMO_BOOTSTRAP,
  DEMO_ENABLED_CONDITIONALS,
  DEMO_EVENT_MAP,
  DEMO_SITUATIONS,
  type DemoIntake,
  type ExternalEventDraft,
} from '../demo/script.js';
/** Local date (YYYY-MM-DD) and time (HH:MM) shapes for API bodies. */
export { HourMinuteSchema, LocalDateSchema } from '../domain/common.js';
/** Status helpers the API needs to filter open tickets. */
export { isTerminal } from '../domain/status.js';
/** The pack's cleaning plan as Job values (planner and card inputs). */
export { jobFromRecord } from '../jobs/job.js';
