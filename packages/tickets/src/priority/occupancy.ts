import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Case } from '../domain/case.js';
import type { Command } from '../domain/commands.js';
import type { OccupancyChange } from '../domain/priority.js';
import type { Job } from '../jobs/job.js';

/**
 * The data pack is a read-only snapshot. Occupancy changes (new booking, cancellation,
 * extension, relocation) are applied as an overlay that answers every ArbioDataSource query
 * as if the change had happened. STUB: lane B implements it.
 */
export const applyOccupancyChanges = (
  _data: ArbioDataSource,
  _changes: readonly OccupancyChange[],
): ArbioDataSource => {
  throw new Error('applyOccupancyChanges: not implemented (lane B)');
};

export interface ReassessInput {
  readonly change: OccupancyChange;
  readonly tickets: readonly Case[];
  /** Data that already includes the change (applyOccupancyChanges). */
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly now: Date;
  readonly config?: CoreConfig;
}

/**
 * Re-runs assessPriority for every open ticket the change can affect and returns the
 * commands to apply (ApplyPriorityAssessment, as the system). STUB: lane B implements it.
 */
export const reassessOnOccupancyChange = (_input: ReassessInput): readonly Command[] => {
  throw new Error('reassessOnOccupancyChange: not implemented (lane B)');
};
