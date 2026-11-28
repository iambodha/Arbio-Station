import type { ProposalStep } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import type { Command } from '../domain/commands.js';
import type { Actor } from '../domain/common.js';
import { type DomainError, domainError } from '../domain/errors.js';
import type { IdGenerator } from '../shared/ids.js';
import { err, ok, type Result } from '../shared/result.js';
import { rootTicketOf } from './intents.js';
import {
  GUEST_MESSAGE_TEMPLATES,
  type GuestMessageTemplate,
  NEW_TICKET_REF,
  NOTICE_KIND,
} from './proposal-kit.js';

export interface StepContext {
  readonly tickets: readonly Case[];
  /** Who confirmed the steps: every command runs as this actor. */
  readonly actor: Actor;
  readonly ids: IdGenerator;
}

const isTemplate = (key: string): key is GuestMessageTemplate =>
  (GUEST_MESSAGE_TEMPLATES as readonly string[]).includes(key);

/**
 * Proposal steps → core commands, in order. Tiers, approvers and consent are NOT decided here:
 * a propose_action step becomes ProposeAction and the core resolves its policy.
 * - open_ticket → OpenProactiveCase (new case id; later NEW_TICKET_REF steps use it)
 * - open_subticket → OpenSubticket; set_owner → HandOverTicket; set_priority → ApplyPriorityAssessment
 * - propose_action → ProposeAction
 * - guest_message → RecordGuestNotified with the template key (templates only, never free text)
 */
export const stepsToCommands = (
  steps: readonly ProposalStep[],
  ctx: StepContext,
): Result<readonly Command[], DomainError> => {
  let newTicketId: string | null = null;
  const caseIdFor = (ticketId: string): Result<string, DomainError> => {
    if (ticketId === NEW_TICKET_REF) {
      return newTicketId
        ? ok(newTicketId)
        : err(domainError('INVALID_DECISION', 'A step refers to a new ticket that no step opens'));
    }
    const root = rootTicketOf(ctx.tickets, ticketId);
    return root ? ok(root.id) : err(domainError('UNKNOWN_TICKET', `No ticket ${ticketId}`));
  };
  const out: Command[] = [];
  const actor = ctx.actor;
  for (const step of steps) {
    if (step.kind === 'open_ticket') {
      newTicketId = ctx.ids.next('cas');
      out.push({ type: 'OpenProactiveCase', caseId: newTicketId, actor, proposal: step.proposal });
      continue;
    }
    const caseId = caseIdFor(step.ticketId);
    if (!caseId.ok) return caseId;
    const ticketId = step.ticketId === NEW_TICKET_REF ? caseId.value : step.ticketId;
    switch (step.kind) {
      case 'open_subticket':
        out.push({ type: 'OpenSubticket', caseId: caseId.value, actor, subticket: step.subticket });
        break;
      case 'set_owner':
        out.push({
          type: 'HandOverTicket',
          caseId: caseId.value,
          actor,
          ticketId,
          toTeam: step.team,
          ...(step.assignee ? { toAssignee: step.assignee } : {}),
          reason: step.reason,
        });
        break;
      case 'set_priority':
        out.push({
          type: 'ApplyPriorityAssessment',
          caseId: caseId.value,
          actor,
          assessment: { ...step.assessment, ticketId: caseId.value },
        });
        break;
      case 'propose_action':
        out.push({
          type: 'ProposeAction',
          caseId: caseId.value,
          actor,
          actionType: step.actionType,
          ...(step.amountEur !== null ? { amountEur: step.amountEur } : {}),
          params: step.params,
          reason: step.reason,
        });
        break;
      case 'guest_message':
        if (!isTemplate(step.templateKey)) {
          return err(
            domainError('VALIDATION_FAILED', `Unknown guest template ${step.templateKey}`),
          );
        }
        out.push({
          type: 'RecordGuestNotified',
          caseId: caseId.value,
          actor,
          reservationId: step.reservationId,
          kind: NOTICE_KIND[step.templateKey],
          channel: 'app',
          templateKey: step.templateKey,
        });
        break;
    }
  }
  return ok(out);
};
