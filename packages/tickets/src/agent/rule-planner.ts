import type { Planner } from './planner.js';

/**
 * Deterministic rule-based planner built on the existing core and detectors (lane B).
 * STUB: lane B implements it.
 */
export const createRulePlanner = (): Planner => ({
  id: 'rules@1',
  plan: async () => {
    throw new Error('createRulePlanner: not implemented (lane B)');
  },
});
