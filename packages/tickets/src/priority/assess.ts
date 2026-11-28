import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Case } from '../domain/case.js';
import type { PriorityAssessment } from '../domain/priority.js';
import type { Job } from '../jobs/job.js';

export interface AssessPriorityOptions {
  readonly jobs?: readonly Job[];
  readonly config?: CoreConfig;
}

/**
 * Building-aware priority. Inputs: severity (category/playbook), a suitable free unit in the
 * same building then the same property (fits guests and beds, free for the remaining nights),
 * remaining stay, upcoming arrivals in the affected unit. A free unit → propose relocation and
 * the repair drops to low; no free unit → the repair escalates (urgent if the guest is in the
 * flat now). STUB: lane B implements it.
 */
export const assessPriority = (
  _ticket: Case,
  _data: ArbioDataSource,
  _now: Date,
  _opts: AssessPriorityOptions = {},
): PriorityAssessment => {
  throw new Error('assessPriority: not implemented (lane B)');
};
