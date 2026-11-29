import { type CoreConfig, defaultConfig } from '../config/index.js';
import { approvalCoverage, resolveActionPolicy } from '../core/policy.js';
import type { ArbioDataSource } from '../data/source.js';
import {
  type CardOption,
  type Decision,
  type DecisionCard,
  DecisionCardSchema,
  type Proposal,
  type ProposalStep,
  ProposalStepSchema,
} from '../domain/agent.js';
import type { Action, Case } from '../domain/case.js';
import type { Command } from '../domain/commands.js';
import { type Approver, approverLabel, type StaffActor } from '../domain/common.js';
import { type ActionType, PRIORITY_RANK, type Tier } from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import type { Reason } from '../domain/priority.js';
import { isTerminal } from '../domain/status.js';
import { type Job, jobFromRecord } from '../jobs/job.js';
import { reason, source } from '../priority/text.js';
import type { IdGenerator } from '../shared/ids.js';
import { err, ok, type Result } from '../shared/result.js';
import { stepProblem } from './guard.js';
import { cleanText, type PlainContext, plainAction, plainProposal } from './plain.js';
import { guestNamesOf, redactText } from './redact.js';
import { stepsToCommands } from './steps.js';

export interface CardInput {
  readonly tickets: readonly Case[];
  /** Cards are filtered to what this person's team and role may decide. */
  readonly viewer: StaffActor;
  readonly data: ArbioDataSource;
  readonly now: Date;
  readonly config?: CoreConfig;
  /** Cleaning plan snapshot for policy previews (defaults to the pack's plan). */
  readonly jobs?: readonly Job[];
}

export const ACTION_LABEL: Readonly<Record<ActionType, string>> = {
  send_guest_message: 'Send a guest message',
  share_self_help_tip: 'Share a self-help tip',
  create_job: 'Create a job',
  resend_access_code: 'Re-send the access code',
  send_backup_key_code: 'Send the backup key code',
  remote_unlock: 'Open the door remotely',
  dispatch_field_ops: 'Send field ops',
  book_technician: 'Book a technician',
  replace_equipment: 'Replace equipment',
  change_to_flat: 'Change to the flat',
  approve_late_checkout: 'Late check-out',
  approve_early_checkin: 'Early check-in',
  extend_stay: 'Extend the stay',
  offer_compensation: 'Offer compensation',
  refund: 'Refund',
  relocate_guest: 'Move the guest',
  book_hotel: 'Book a hotel',
  block_calendar: 'Block the calendar',
  cancel_reservation: 'Cancel the reservation',
  contact_owner: 'Contact the owner',
  release_backup_code: 'Release the backup code',
};

const TIER_RANK: Readonly<Record<Tier, number>> = { safe_auto: 0, one_tap: 1, human_only: 2 };

const TIER_TEXT: Readonly<Record<Tier, string>> = {
  safe_auto: 'Runs automatically.',
  one_tap: 'One tap: once approved, the system may carry it out.',
  human_only: 'A person carries it out after approval.',
};

interface Ctx {
  readonly ticket: Case;
  readonly data: ArbioDataSource;
  readonly now: Date;
  readonly config: CoreConfig;
  readonly jobs: readonly Job[];
  readonly names: readonly string[];
}

const unitNameOf = (ticket: Case, data: ArbioDataSource) => {
  const unitId = ticket.refs.unitIds[0];
  return (
    (unitId ? data.unit(unitId)?.profile.name : undefined) ?? ticket.refs.buildingId ?? ticket.id
  );
};

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** Line 1: flat and ticket; line 2: why, in plain words. Never more than two lines. */
const twoLines = (ctx: Ctx, second: string): string =>
  `${unitNameOf(ctx.ticket, ctx.data)}: ${clip(
    redactText(ctx.ticket.title, ctx.names),
    80,
  )}\n${clip(capFirst(cleanText(redactText(second, ctx.names)).replaceAll('\n', ' ')), 200)}`;

const capFirst = (s: string) => (s.length === 0 ? s : `${s[0]?.toUpperCase() ?? ''}${s.slice(1)}`);

const plainCtx = (ctx: Ctx): PlainContext => ({
  ticket: ctx.ticket,
  data: ctx.data,
  now: ctx.now,
  config: ctx.config,
});

const safeReasons = (reasons: readonly Reason[], names: readonly string[]): Reason[] =>
  reasons.map((r) => ({ ...r, text: cleanText(redactText(r.text, names)) }));

type ActionStep = Extract<ProposalStep, { kind: 'propose_action' }>;

const policyOf = (step: ActionStep, ctx: Ctx) =>
  resolveActionPolicy({
    type: step.actionType,
    amountEur: step.amountEur,
    params: step.params,
    state: ctx.ticket,
    now: ctx.now,
    data: ctx.data,
    jobs: ctx.jobs,
    config: ctx.config,
  });

const stepConsequence = (step: ProposalStep, ctx: Ctx): string => {
  switch (step.kind) {
    case 'open_ticket':
      return `Opens a ticket for ${step.proposal.owningTeam}: ${step.proposal.title}.`;
    case 'open_subticket':
      return `Opens a subticket for ${step.subticket.owningTeam}: ${redactText(step.subticket.description, ctx.names)}`;
    case 'set_owner':
      return `Hands the ticket to ${step.team}${step.assignee ? ` (${step.assignee})` : ''}.`;
    case 'set_priority':
      return `Priority ${ctx.ticket.priority} → ${step.assessment.priority}.`;
    case 'guest_message':
      return `Sends the guest the "${step.templateKey}" template (${step.language}); templates only.`;
    case 'propose_action': {
      const policy = policyOf(step, ctx);
      const money = step.amountEur !== null ? ` ${step.amountEur} EUR.` : '';
      if (!policy.ok) return `${ACTION_LABEL[step.actionType]}:${money} ${policy.error.message}.`;
      const p = policy.value;
      return `${ACTION_LABEL[step.actionType]}:${money} ${TIER_TEXT[p.tier]} Approver: ${approverLabel(
        p.requiredApprover,
      )}.${p.needsOwnerConsent ? " Needs the owner's written consent first." : ''}`;
    }
  }
};

/** The approver and tier of a set of steps: the strictest action, else the ticket's team. */
const stepsPolicy = (
  steps: readonly ProposalStep[],
  ctx: Ctx,
): { readonly approver: Approver; readonly tier: Tier } => {
  let tier: Tier = 'one_tap';
  let approver: Approver | null = null;
  let strictest = -1;
  for (const step of steps) {
    if (step.kind !== 'propose_action') continue;
    const policy = policyOf(step, ctx);
    const t = policy.ok ? policy.value.tier : 'one_tap';
    const a = policy.ok
      ? policy.value.requiredApprover
      : { kind: 'team' as const, team: ctx.ticket.owningTeam };
    if (TIER_RANK[t] > strictest) {
      strictest = TIER_RANK[t];
      tier = t === 'safe_auto' ? 'one_tap' : t;
      approver = a.kind === 'none' ? null : a;
    } else if (!approver && a.kind !== 'none') {
      approver = a;
    }
  }
  return { tier, approver: approver ?? { kind: 'team', team: ctx.ticket.owningTeam } };
};

const option = (
  id: string,
  label: string,
  steps: readonly ProposalStep[],
  ctx: Ctx,
): CardOption => ({
  id,
  label,
  tier: stepsPolicy(steps, ctx).tier,
  steps: [...steps],
  consequences: steps.map((s) => stepConsequence(s, ctx)),
});

const deadlineOf = (ticket: Case, now: Date): string | null => {
  const future = ticket.warnings
    .map((w) => w.dueAt)
    .filter((d): d is string => d !== null && new Date(d).getTime() > now.getTime());
  return [ticket.dueAt, ...future].filter((d): d is string => d !== null).sort()[0] ?? null;
};

const labelOf = (steps: readonly ProposalStep[]): string => {
  const first = steps.find((s) => s.kind === 'propose_action') ?? steps[0];
  if (!first) return 'Confirm';
  switch (first.kind) {
    case 'propose_action':
      return ACTION_LABEL[first.actionType];
    case 'open_ticket':
      return 'Open the ticket';
    case 'open_subticket':
      return `Open a subticket for ${first.subticket.owningTeam}`;
    case 'set_owner':
      return `Hand over to ${first.team}`;
    case 'set_priority':
      return `Set priority to ${first.assessment.priority}`;
    case 'guest_message':
      return 'Send the guest message';
  }
};

export const proposalCardId = (proposalId: string) => `card:${proposalId}`;
export const actionCardId = (actionId: string) => `card:${actionId}`;

const proposalCard = (p: Proposal, ctx: Ctx): DecisionCard => {
  const recommended = option('recommended', labelOf(p.steps), p.steps, ctx);
  const { approver } = stepsPolicy(p.steps, ctx);
  const plain = plainProposal(p, plainCtx(ctx), (t) => redactText(t, ctx.names));
  return DecisionCardSchema.parse({
    ...plain,
    id: proposalCardId(p.id),
    subject: { kind: 'proposal', proposalId: p.id },
    ticketId: ctx.ticket.id,
    buildingId: ctx.ticket.refs.buildingId,
    title: clip(redactText(p.title, ctx.names), 200),
    summary: twoLines(ctx, plain.why),
    recommended,
    alternatives: p.alternatives.map((a) =>
      option(a.id, redactText(a.label, ctx.names), a.steps, ctx),
    ),
    reasons: safeReasons(p.reasons, ctx.names),
    consequences: recommended.consequences,
    deadline: deadlineOf(ctx.ticket, ctx.now),
    requiredApprover: approver,
    priority: ctx.ticket.priority,
    createdAt: p.createdAt,
  });
};

const actionCard = (a: Action, ctx: Ctx): DecisionCard => {
  const money = a.amount ? ` ${a.amount.amount} EUR` : '';
  const consequences = [
    TIER_TEXT[a.tier],
    ...(a.amount ? [`Pays${money}.`] : []),
    ...(a.needsOwnerConsent
      ? ["Needs the owner's written consent before it can run (Property Management asks)."]
      : []),
    ...(a.type === 'relocate_guest'
      ? [
          'Hold the flat before telling the guest, offer this one option, and say any downgrade clearly.',
        ]
      : []),
  ];
  const plain = plainAction(a, plainCtx(ctx));
  return DecisionCardSchema.parse({
    ...plain,
    id: actionCardId(a.id),
    subject: { kind: 'action', actionId: a.id },
    ticketId: ctx.ticket.id,
    buildingId: ctx.ticket.refs.buildingId,
    title: `${ACTION_LABEL[a.type]}${money} · ${unitNameOf(ctx.ticket, ctx.data)}`,
    summary: twoLines(ctx, plain.why),
    recommended: { id: 'approve', label: `Approve${money}`, tier: a.tier, steps: [], consequences },
    alternatives: [
      {
        id: 'reject',
        label: 'Reject',
        tier: a.tier,
        steps: [],
        consequences: ['Nothing is done; the proposer sees the reason.'],
      },
    ],
    reasons: [
      reason('proposed', redactText(a.reason, ctx.names), [
        source('event', a.id, `proposed by ${a.proposedBy.source}`),
      ]),
      ...a.policyNotes.map((n) =>
        reason('policy', redactText(n, ctx.names), [source('config', `actions.${a.type}`, a.tier)]),
      ),
    ],
    consequences,
    deadline: deadlineOf(ctx.ticket, ctx.now),
    requiredApprover: a.requiredApprover,
    priority: ctx.ticket.priority,
    createdAt: a.proposedAt,
  });
};

const byUrgency = (a: DecisionCard, b: DecisionCard): number =>
  PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
  (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999') ||
  a.createdAt.localeCompare(b.createdAt) ||
  a.id.localeCompare(b.id);

/**
 * Decision cards for one person, most urgent first (priority, then deadline, then age):
 * - proposals without a decision, when the person may approve their recommended steps
 *   (strictest action's approver; the ticket's owning team when no action needs one);
 * - actions waiting for approval (state proposed, not safe_auto) the person may approve
 *   (approvalCoverage), except a two-person approval they already gave their half of.
 * Text from outside is redacted: no guest names, contact details or codes.
 */
export const buildDecisionCards = (input: CardInput): readonly DecisionCard[] => {
  const config = input.config ?? defaultConfig;
  const jobs = input.jobs ?? input.data.jobs().map(jobFromRecord);
  const cards: DecisionCard[] = [];
  for (const ticket of input.tickets) {
    if (isTerminal(ticket.status)) continue;
    const ctx: Ctx = {
      ticket,
      data: input.data,
      now: input.now,
      config,
      jobs,
      names: guestNamesOf(input.data, ticket.refs.reservationIds),
    };
    for (const p of ticket.proposals) {
      const decided = ticket.decisions.some(
        (d) => d.subject.kind === 'proposal' && d.subject.proposalId === p.id,
      );
      if (decided) continue;
      const card = proposalCard(p, ctx);
      if (approvalCoverage(input.viewer, card.requiredApprover) === 'none') continue;
      cards.push(card);
    }
    for (const a of ticket.actions) {
      if (a.state !== 'proposed' || a.tier === 'safe_auto') continue;
      const coverage = approvalCoverage(input.viewer, a.requiredApprover);
      if (coverage === 'none') continue;
      if (coverage !== 'full' && a.approvals.some((x) => x.actorId === input.viewer.staffId))
        continue;
      cards.push(actionCard(a, ctx));
    }
  }
  return cards.sort(byUrgency);
};

export interface DecisionContext {
  readonly tickets: readonly Case[];
  /** The signed-in person who decided. Commands they cause carry approvedBy = their staffId. */
  readonly actor: StaffActor;
  readonly ids: IdGenerator;
  readonly now: Date;
}

type Edit = Decision['edits'][number];

const segmentsOf = (path: string) => path.split('.').filter((s) => s.length > 0);

/** Never a path segment: they reach Object.prototype (prototype pollution, §9.6 #4). */
const UNSAFE_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Own properties only: inherited members are never read or written through an edit path. */
const getPath = (value: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>(
    (v, key) =>
      typeof v === 'object' && v !== null && !UNSAFE_SEGMENTS.has(key) && Object.hasOwn(v, key)
        ? (v as Record<string, unknown>)[key]
        : undefined,
    value,
  );

const setPath = (value: unknown, path: readonly string[], to: Edit['to']): boolean => {
  const parent = getPath(value, path.slice(0, -1));
  const key = path.at(-1);
  if (typeof parent !== 'object' || parent === null || key === undefined) return false;
  if (UNSAFE_SEGMENTS.has(key)) return false;
  (parent as Record<string, unknown>)[key] = to;
  return true;
};

const sameValue = (a: unknown, b: Edit['from']) => a === b || (a === undefined && b === null);

/** The share of the nightly rate an edited compensation amount means, if the params tell. */
const shareOf = (amount: number, params: Readonly<Record<string, unknown>>): number | null => {
  const { nights, nightlyRate } = params;
  if (typeof nights !== 'number' || typeof nightlyRate !== 'number' || nights * nightlyRate <= 0) {
    return null;
  }
  return Math.round((amount / (nights * nightlyRate)) * 100) / 100;
};

/**
 * Normalised correction key for learning (RuleSuggestion pattern):
 * - an edited compensation amount → "compensation_share:<severity>" (plus a derived `share` edit)
 * - an edited team/assignee → "owner:<category>"; an edited priority → "priority:<category>"
 * - otherwise the edited field name ("amount", "newCheckOutTime", …)
 */
const correctionFor = (
  edit: Edit,
  ticket: Case,
  actionType: ActionType | null,
  params: Readonly<Record<string, unknown>> | null,
): { correction: string; derived: Edit | null } => {
  const field = segmentsOf(edit.path).at(-1) ?? edit.path;
  if (field === 'amountEur') {
    const severity = params?.severity;
    const to = typeof edit.to === 'number' ? shareOf(edit.to, params ?? {}) : null;
    const from = typeof edit.from === 'number' ? shareOf(edit.from, params ?? {}) : null;
    if (actionType === 'offer_compensation' && typeof severity === 'string' && to !== null) {
      return {
        correction: `compensation_share:${severity}`,
        derived: { path: 'share', from, to },
      };
    }
    return { correction: 'amount', derived: null };
  }
  if (['owningTeam', 'team', 'toTeam', 'assignee'].includes(field)) {
    return { correction: `owner:${ticket.category}`, derived: null };
  }
  if (field === 'priority') return { correction: `priority:${ticket.category}`, derived: null };
  return { correction: field, derived: null };
};

const firstActionStep = (steps: readonly ProposalStep[]): ActionStep | undefined =>
  steps.find((s): s is ActionStep => s.kind === 'propose_action');

const invalid = (message: string) => err(domainError('INVALID_DECISION', message));

/** Path segments a decision may never edit: the step's kind, target ticket, action and guest. */
const LOCKED_SEGMENTS: ReadonlySet<string> = new Set([
  'kind',
  'ticketId',
  'actionType',
  'reservationId',
  'templateKey',
  'proposal',
]);

const subjectKey = (s: DecisionCard['subject']) =>
  s.kind === 'action' ? `action:${s.actionId}` : `proposal:${s.proposalId}`;

/**
 * A human decision on a card → core commands, RecordDecision first. The decision is completed
 * for learning (actionType, correction). The core still enforces authority on every command:
 * confirming a card you may not approve records your decision and a PolicyEvaluated denial.
 * - action card: confirm → ApproveAction; edit amountEur → ApproveAction with amountEur;
 *   edit params → RejectAction + ProposeAction with the edited params; reject → RejectAction
 * - proposal card: confirm / edit → the (edited) recommended steps; choose_alternative → that
 *   option's steps; reject → only RecordDecision
 */
export const decisionToCommands = (
  decision: Decision,
  card: DecisionCard,
  ctx: DecisionContext,
): Result<readonly Command[], DomainError> => {
  if (decision.cardId !== card.id)
    return invalid(`Decision is for card ${decision.cardId}, not ${card.id}`);
  if (decision.ticketId !== card.ticketId)
    return invalid('Decision and card name different tickets');
  if (subjectKey(decision.subject) !== subjectKey(card.subject)) {
    return invalid('Decision and card have different subjects');
  }
  const ticket = ctx.tickets.find((t) => t.id === card.ticketId);
  if (!ticket) return err(domainError('UNKNOWN_TICKET', `No ticket ${card.ticketId}`));
  const actor = ctx.actor;
  const record = (d: Decision): Command => ({
    type: 'RecordDecision',
    caseId: ticket.id,
    actor,
    decision: d,
  });
  const base = { caseId: ticket.id, actor };

  if (card.subject.kind === 'action') {
    const actionId = card.subject.actionId;
    const action = ticket.actions.find((a) => a.id === actionId);
    if (!action) return err(domainError('UNKNOWN_ACTION', `No action ${actionId}`));
    const learn = { ...decision, actionType: action.type };
    const rejectReason = decision.reason ?? 'Rejected on the decision card';
    switch (decision.outcome) {
      case 'confirm':
        return ok([
          record({ ...learn, correction: null }),
          { ...base, type: 'ApproveAction', actionId },
        ]);
      case 'reject':
        return ok([
          record({ ...learn, correction: 'rejected' }),
          { ...base, type: 'RejectAction', actionId, reason: rejectReason },
        ]);
      case 'choose_alternative':
        if (decision.optionId !== 'reject')
          return invalid(`Unknown option ${decision.optionId ?? ''}`);
        return ok([
          record({ ...learn, correction: 'rejected' }),
          { ...base, type: 'RejectAction', actionId, reason: rejectReason },
        ]);
      case 'edit': {
        const first = decision.edits[0];
        if (!first) return invalid('An edit needs at least one change');
        const draft = { amountEur: action.amount?.amount ?? null, params: { ...action.params } };
        for (const e of decision.edits) {
          const path = segmentsOf(e.path);
          const okPath = e.path === 'amountEur' || (path[0] === 'params' && path.length === 2);
          if (!okPath) return invalid(`Cannot edit ${e.path} on an action card`);
          if (!sameValue(getPath(draft, path), e.from))
            return invalid(`Stale edit: ${e.path} changed`);
          if (e.path === 'amountEur' && typeof e.to !== 'number')
            return invalid('amountEur must be a number');
          setPath(draft, path, e.to);
        }
        const { correction, derived } = correctionFor(first, ticket, action.type, action.params);
        const learned = {
          ...learn,
          correction,
          edits: [...decision.edits, ...(derived ? [derived] : [])],
        };
        const paramsEdited = decision.edits.some((e) => e.path !== 'amountEur');
        if (!paramsEdited) {
          return ok([
            record(learned),
            {
              ...base,
              type: 'ApproveAction',
              actionId,
              ...(draft.amountEur !== null ? { amountEur: draft.amountEur } : {}),
            },
          ]);
        }
        const changed = decision.edits
          .map((e) => `${e.path} ${String(e.from)} → ${String(e.to)}`)
          .join(', ');
        return ok([
          record(learned),
          {
            ...base,
            type: 'RejectAction',
            actionId,
            reason: `Edited on the decision card: ${changed}`,
          },
          {
            ...base,
            type: 'ProposeAction',
            actionType: action.type,
            ...(draft.amountEur !== null ? { amountEur: draft.amountEur } : {}),
            params: draft.params,
            reason: action.reason,
          },
        ]);
      }
    }
  }

  const proposalId = card.subject.proposalId;
  if (!ticket.proposals.some((p) => p.id === proposalId)) {
    return err(domainError('UNKNOWN_PROPOSAL', `No proposal ${proposalId}`));
  }
  const stepCtx = { tickets: ctx.tickets, actor, ids: ctx.ids };
  const actionTypeOf = (steps: readonly ProposalStep[]) =>
    firstActionStep(steps)?.actionType ?? null;
  switch (decision.outcome) {
    case 'confirm': {
      const commands = stepsToCommands(card.recommended.steps, stepCtx);
      if (!commands.ok) return commands;
      return ok([
        record({ ...decision, actionType: actionTypeOf(card.recommended.steps), correction: null }),
        ...commands.value,
      ]);
    }
    case 'reject':
      return ok([
        record({
          ...decision,
          actionType: actionTypeOf(card.recommended.steps),
          correction: 'rejected',
        }),
      ]);
    case 'choose_alternative': {
      const alt = card.alternatives.find((a) => a.id === decision.optionId);
      if (!alt) return invalid(`Unknown option ${decision.optionId ?? ''}`);
      const commands = stepsToCommands(alt.steps, stepCtx);
      if (!commands.ok) return commands;
      return ok([
        record({
          ...decision,
          actionType: actionTypeOf(alt.steps),
          correction: `alternative:${alt.id}`,
        }),
        ...commands.value,
      ]);
    }
    case 'edit': {
      const first = decision.edits[0];
      if (!first) return invalid('An edit needs at least one change');
      const draft = { steps: structuredClone(card.recommended.steps) as unknown[] };
      for (const e of decision.edits) {
        const path = segmentsOf(e.path);
        if (path[0] !== 'steps' || path.length < 3) return invalid(`Cannot edit ${e.path}`);
        // What a step is and whom it is for are not editable (a card is about this guest).
        if (path.some((segment) => LOCKED_SEGMENTS.has(segment) || UNSAFE_SEGMENTS.has(segment))) {
          return invalid(`Cannot edit ${e.path}`);
        }
        if (!sameValue(getPath(draft, path), e.from))
          return invalid(`Stale edit: ${e.path} changed`);
        if (!setPath(draft, path, e.to)) return invalid(`Cannot edit ${e.path}`);
      }
      // Edited steps are untrusted input again: they must still be valid steps.
      const steps: ProposalStep[] = [];
      for (const raw of draft.steps) {
        const parsed = ProposalStepSchema.safeParse(raw);
        if (!parsed.success)
          return invalid(`Edited step is not valid: ${parsed.error.issues[0]?.message ?? ''}`);
        const problem = stepProblem(parsed.data, ticket, [], ctx.tickets);
        if (problem) return invalid(`Edited step does not fit this ticket: ${problem}`);
        steps.push(parsed.data);
      }
      const stepIndex = Number(segmentsOf(first.path)[1]);
      const edited = card.recommended.steps[stepIndex];
      const editedAction = edited?.kind === 'propose_action' ? edited : undefined;
      const { correction, derived } = correctionFor(
        first,
        ticket,
        editedAction?.actionType ?? actionTypeOf(steps),
        editedAction?.params ?? null,
      );
      const commands = stepsToCommands(steps, stepCtx);
      if (!commands.ok) return commands;
      return ok([
        record({
          ...decision,
          actionType: editedAction?.actionType ?? actionTypeOf(steps),
          correction,
          edits: [...decision.edits, ...(derived ? [derived] : [])],
        }),
        ...commands.value,
      ]);
    }
  }
};
