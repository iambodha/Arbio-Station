import { type Proposal, ProposalSchema, type ProposalStep } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import type { Planner, PlannerInput } from './planner.js';
import { GUEST_MESSAGE_TEMPLATES, NEW_TICKET_REF } from './proposal-kit.js';
import { redactText } from './redact.js';

/**
 * LLM_PLANNER_SLOT, the guard: any planner's output is untrusted input. Each proposal must
 * parse against the contract (validatePlannerOutput's schema) AND make sense for the world it
 * claims to be about; otherwise it is dropped with a reason. Free text is redacted. The core
 * then decides tiers, approvers and consent as for any other proposal.
 */
export interface GuardReport {
  readonly accepted: readonly Proposal[];
  readonly rejected: readonly { readonly index: number; readonly reason: string }[];
}

const rootOf = (tickets: readonly Case[], id: string) =>
  tickets.find((t) => t.id === id || t.subtickets.some((s) => s.id === id));

/** Why a step does not fit the world it claims to be about (null: it fits). Also used for edits. */
export const stepProblem = (
  step: ProposalStep,
  ticket: Case | null,
  opens: readonly string[],
  tickets: readonly Case[],
): string | null => {
  if (step.kind === 'open_ticket') return null;
  if (step.ticketId === NEW_TICKET_REF) {
    return opens.length > 0 ? null : 'step refers to a new ticket that no step opens';
  }
  const root = rootOf(tickets, step.ticketId);
  if (!root) return `unknown ticket ${step.ticketId}`;
  if (ticket && root.id !== ticket.id) return `step is about another ticket (${root.id})`;
  const reservations = root.refs.reservationIds;
  if (step.kind === 'guest_message') {
    if (!(GUEST_MESSAGE_TEMPLATES as readonly string[]).includes(step.templateKey)) {
      return `unknown guest template ${step.templateKey}`;
    }
    if (!reservations.includes(step.reservationId)) return 'guest message to another guest';
  }
  if (step.kind === 'propose_action') {
    const rsv = step.params.reservationId;
    if (typeof rsv === 'string' && !reservations.includes(rsv)) {
      return 'action for a reservation that is not on the ticket';
    }
  }
  return null;
};

const redactProposal = (p: Proposal): Proposal => ({
  ...p,
  title: redactText(p.title),
  summary: redactText(p.summary),
  reasons: p.reasons.map((r) => ({ ...r, text: redactText(r.text) })),
});

export const checkProposals = (raw: unknown, input: PlannerInput): GuardReport => {
  const items = Array.isArray(raw) ? raw : [];
  const accepted: Proposal[] = [];
  const rejected: { index: number; reason: string }[] = [];
  if (!Array.isArray(raw)) rejected.push({ index: -1, reason: 'planner output is not a list' });
  items.forEach((item, index) => {
    const parsed = ProposalSchema.safeParse(item);
    if (!parsed.success) {
      rejected.push({ index, reason: parsed.error.issues[0]?.message ?? 'invalid proposal' });
      return;
    }
    const p = parsed.data;
    const ticket = p.ticketId ? (rootOf(input.tickets, p.ticketId) ?? null) : null;
    if (p.ticketId && !ticket) {
      rejected.push({ index, reason: `unknown ticket ${p.ticketId}` });
      return;
    }
    const all = [...p.steps, ...p.alternatives.flatMap((a) => a.steps)];
    const opens = all.filter((s) => s.kind === 'open_ticket').map(() => NEW_TICKET_REF);
    if (!ticket && opens.length === 0) {
      rejected.push({ index, reason: 'a proposal without a ticket must open one' });
      return;
    }
    const problem = all
      .map((s) => stepProblem(s, ticket, opens, input.tickets))
      .find((x) => x !== null);
    if (problem) {
      rejected.push({ index, reason: problem });
      return;
    }
    accepted.push(redactProposal(p));
  });
  return { accepted, rejected };
};

/** Wraps any planner (rule-based or LLM) so only guarded output leaves it. Never throws. */
export const guardPlanner = (inner: Planner): Planner => ({
  id: inner.id,
  plan: async (input) => {
    let raw: unknown;
    try {
      raw = await inner.plan(input);
    } catch {
      return [];
    }
    return checkProposals(raw, input).accepted;
  },
});
