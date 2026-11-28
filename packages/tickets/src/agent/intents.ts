import type { Proposal } from '../domain/agent.js';
import type { DomainError } from '../domain/errors.js';
import type { Intent } from '../domain/intent.js';
import type { Result } from '../shared/result.js';
import type { PlannerInput } from './planner.js';

/**
 * Bots send intents, never actions: the core maps an intent to proposal steps (actions,
 * tiers and approvers are then resolved by the core policy). STUB: lane B implements it.
 */
export const mapIntent = (_intent: Intent, _input: PlannerInput): Result<Proposal, DomainError> => {
  throw new Error('mapIntent: not implemented (lane B)');
};
