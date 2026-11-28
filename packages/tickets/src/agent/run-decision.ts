import { approvalCoverage } from '../core/policy.js';
import type { Decision, DecisionCard } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import type { Command, CommandInput } from '../domain/commands.js';
import type { DomainError } from '../domain/errors.js';
import type { CaseEvent } from '../domain/events.js';
import { ok, type Result } from '../shared/result.js';
import { type DecisionContext, decisionToCommands } from './cards.js';

/** What runDecision needs from CaseService (its execute method fits). */
export interface CommandExecutor {
  execute(
    input: CommandInput,
  ): Promise<Result<{ readonly case: Case; readonly events: readonly CaseEvent[] }, DomainError>>;
}

export interface DecisionRun {
  readonly commands: readonly Command[];
  readonly events: readonly CaseEvent[];
}

/**
 * Read and confirm in one tap: runs decisionToCommands through the core, then approves every
 * action the decision just proposed that the deciding person may approve in full (the core
 * checks again). Actions outside their authority stay pending and become someone else's card.
 * Stops at the first DomainError (earlier commands stay applied; the error says which failed).
 */
export const runDecision = async (
  executor: CommandExecutor,
  decision: Decision,
  card: DecisionCard,
  ctx: DecisionContext,
): Promise<Result<DecisionRun, DomainError>> => {
  const planned = decisionToCommands(decision, card, ctx);
  if (!planned.ok) return planned;
  const commands: Command[] = [];
  const events: CaseEvent[] = [];
  const run = async (command: Command): Promise<Result<readonly CaseEvent[], DomainError>> => {
    const r = await executor.execute(command);
    if (!r.ok) return r;
    commands.push(command);
    events.push(...r.value.events);
    return ok(r.value.events);
  };
  for (const command of planned.value) {
    const produced = await run(command);
    if (!produced.ok) return produced;
    if (decision.outcome === 'reject') continue;
    // Approve right away, before the next step: e.g. the move is held before the guest is told.
    for (const e of produced.value) {
      if (
        e.type !== 'ActionProposed' ||
        e.payload.action.proposedBy.actorId !== ctx.actor.staffId ||
        e.payload.action.tier === 'safe_auto' ||
        approvalCoverage(ctx.actor, e.payload.action.requiredApprover) !== 'full'
      ) {
        continue;
      }
      const approved = await run({
        type: 'ApproveAction',
        caseId: e.caseId,
        actor: ctx.actor,
        actionId: e.payload.action.id,
      });
      if (!approved.ok) return approved;
    }
  }
  return ok({ commands, events });
};
