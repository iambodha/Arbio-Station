import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Decision, DecisionCard } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import type { Command } from '../domain/commands.js';
import type { StaffActor } from '../domain/common.js';
import type { DomainError } from '../domain/errors.js';
import type { IdGenerator } from '../shared/ids.js';
import type { Result } from '../shared/result.js';

export interface CardInput {
  readonly tickets: readonly Case[];
  /** Cards are filtered to what this person's team and role may decide. */
  readonly viewer: StaffActor;
  readonly data: ArbioDataSource;
  readonly now: Date;
  readonly config?: CoreConfig;
}

/**
 * Decision cards for one person, most urgent first: pending agent proposals and actions that
 * wait for this person's approval. STUB: lane B implements it.
 */
export const buildDecisionCards = (_input: CardInput): readonly DecisionCard[] => {
  throw new Error('buildDecisionCards: not implemented (lane B)');
};

export interface DecisionContext {
  readonly tickets: readonly Case[];
  /** The signed-in person who decided. Commands they cause carry approvedBy = their staffId. */
  readonly actor: StaffActor;
  readonly ids: IdGenerator;
  readonly now: Date;
}

/**
 * A human decision on a card → the core commands to run, RecordDecision first.
 * STUB: lane B implements it.
 */
export const decisionToCommands = (
  _decision: Decision,
  _card: DecisionCard,
  _ctx: DecisionContext,
): Result<readonly Command[], DomainError> => {
  throw new Error('decisionToCommands: not implemented (lane B)');
};
