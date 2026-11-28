import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Job } from '../jobs/job.js';
import type { IdGenerator } from '../shared/ids.js';
import type { Clock } from '../shared/time.js';

/**
 * Everything decide() may look at besides the case itself. All of it is injected, so the
 * same command on the same state with the same context always yields the same events.
 */
export interface DecideContext {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly data: ArbioDataSource;
  /** Snapshot of the cleaning and repair plan at decision time. */
  readonly jobs: readonly Job[];
  readonly config: CoreConfig;
}

export interface HandlerContext extends DecideContext {
  readonly now: Date;
}
