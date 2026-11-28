import type { CoreConfig } from '../config/index.js';
import type { Decision } from '../domain/agent.js';
import type { DomainError } from '../domain/errors.js';
import type {
  AutonomyStat,
  LearningCommand,
  LearningEvent,
  LearningState,
  PolicyVersion,
  RuleSuggestion,
} from '../domain/learning.js';
import type { IdGenerator } from '../shared/ids.js';
import type { Result } from '../shared/result.js';
import type { Clock } from '../shared/time.js';

/**
 * The learning loop with a human in charge (policy stream).
 * STUBS: lane B implements them; initialLearningState is final.
 */

export const initialLearningState = (): LearningState => ({
  version: 0,
  decisions: [],
  suggestions: [],
  autonomySuggestions: [],
  stats: [],
  policyVersions: [],
  promoted: [],
});

export interface LearningContext {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly config: CoreConfig;
}

/** Per action type: proposals, accepted unchanged, edited, rejected. */
export const computeAutonomyStats = (_decisions: readonly Decision[]): readonly AutonomyStat[] => {
  throw new Error('computeAutonomyStats: not implemented (lane B)');
};

/** Same kind of correction repeated ≥ threshold times → a pending RuleSuggestion. */
export const detectRuleSuggestions = (_input: {
  readonly decisions: readonly Decision[];
  readonly existing: readonly RuleSuggestion[];
  readonly config: CoreConfig;
  readonly now: Date;
  readonly ids: IdGenerator;
}): readonly RuleSuggestion[] => {
  throw new Error('detectRuleSuggestions: not implemented (lane B)');
};

export const decideLearning = (
  _command: LearningCommand,
  _state: LearningState,
  _ctx: LearningContext,
): Result<readonly LearningEvent[], DomainError> => {
  throw new Error('decideLearning: not implemented (lane B)');
};

export const evolveLearning = (_state: LearningState, _event: LearningEvent): LearningState => {
  throw new Error('evolveLearning: not implemented (lane B)');
};

export const replayLearning = (events: readonly LearningEvent[]): LearningState =>
  events.reduce(evolveLearning, initialLearningState());

/** Versioned config: base config + the changes of every approved policy version, in order. */
export const applyPolicy = (_base: CoreConfig, _versions: readonly PolicyVersion[]): CoreConfig => {
  throw new Error('applyPolicy: not implemented (lane B)');
};
