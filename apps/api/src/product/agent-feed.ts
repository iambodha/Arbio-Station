import type {
  AgentActivityItem,
  AgentActivityKind,
  AgentSummary,
} from '@arbio-station/api-client/contracts';
import {
  ACTION_GERUND,
  actionSentence,
  type Case,
  type CaseEvent,
  type CoreConfig,
  guestNamesOf,
  type LearningState,
  type PlainContext,
  plainProposal,
  type Proposal,
  redactText,
  policyChangePlain,
  stepsSentence,
} from '@arbio-station/tickets';
import type { RowContext } from './tickets.js';
import { channelOf } from './tickets.js';

/**
 * The agent feed (docs/product/AGENTIC_UX.md): what Station did on its own, what it proposed,
 * what people decided on its proposals, what it learned and which tickets it opened from
 * calls. Built from the ticket event streams and the learning (policy) stream. Every `text`
 * is one plain sentence; no ids, files or config keys.
 */

const lowerFirst = (s: string) =>
  s.length > 1 && /[A-Z][a-z]/.test(s.slice(0, 2)) ? `${s[0]?.toLowerCase()}${s.slice(1)}` : s;

const STATION = { type: 'agent', name: 'Station' } as const;

const berlinDate = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);

export interface FeedInput {
  readonly tickets: readonly Case[];
  readonly histories: ReadonlyMap<string, readonly CaseEvent[]>;
  readonly learning: LearningState;
  readonly config: CoreConfig;
  readonly ctx: RowContext;
}

const CHANNEL_TEXT: Readonly<Record<string, string>> = {
  voice: 'from a voice call',
  chat: 'from a chat',
  guest_app: 'from the guest app',
  email: 'from an email',
  system: 'after its own check of the calendar and devices',
};

/** All feed items, newest first. */
export const agentActivity = (input: FeedInput): AgentActivityItem[] => {
  const { ctx, config } = input;
  const items: AgentActivityItem[] = [];
  for (const ticket of input.tickets) {
    const events = input.histories.get(ticket.id) ?? [];
    const names = guestNamesOf(ctx.data, ticket.refs.reservationIds);
    const title = redactText(ticket.title, names);
    const plain: PlainContext = { ticket, data: ctx.data, now: ctx.now, config };
    const scrub = (t: string) => redactText(t, names);
    const proposals = new Map<string, Proposal>();
    for (const e of events) {
      if (e.type === 'ProposalRecorded') proposals.set(e.payload.proposal.id, e.payload.proposal);
    }
    const headlineOf = (p: Proposal) => plainProposal(p, plain, scrub).headline;
    const push = (
      e: CaseEvent,
      kind: AgentActivityKind,
      text: string,
      actor: AgentActivityItem['actor'],
    ) =>
      items.push({
        id: `${e.caseId}:${e.seq}`,
        at: new Date(e.occurredAt).toISOString(),
        ticketId: ticket.id,
        ticketTitle: title,
        kind,
        text,
        actor,
      });
    const staffName = (e: CaseEvent) =>
      (e.actorId ? ctx.names.staff(e.actorId) : null) ?? e.actorId ?? 'Someone';

    for (const e of events) {
      switch (e.type) {
        case 'CaseOpened': {
          if (e.source !== 'bot' && e.source !== 'system') break;
          const channel = channelOf(ticket, ctx);
          push(
            e,
            'opened',
            `Station opened a ticket ${CHANNEL_TEXT[channel] ?? ''}: ${lowerFirst(title)}`.replace(
              '  ',
              ' ',
            ),
            STATION,
          );
          break;
        }
        case 'ProposalRecorded':
          push(
            e,
            'proposed',
            `Station suggested: ${lowerFirst(headlineOf(e.payload.proposal))}`,
            STATION,
          );
          break;
        case 'DecisionRecorded': {
          const d = e.payload.decision;
          const who = staffName(e);
          const actor = { type: 'staff', name: who } as const;
          let what = 'a suggestion';
          if (d.subject.kind === 'proposal') {
            const p = proposals.get(d.subject.proposalId);
            if (p) {
              const alt =
                d.outcome === 'choose_alternative'
                  ? p.alternatives.find((a) => a.id === d.optionId)
                  : undefined;
              what = alt
                ? (p.optionPlain?.[alt.id]?.replaceAll('{guest}', 'the guest') ??
                  stepsSentence(alt.steps, p.reasons, plain))
                : headlineOf(p);
            }
          } else {
            const subject = d.subject;
            const a = ticket.actions.find((x) => x.id === subject.actionId);
            if (a) what = actionSentence(a.type, a.amount?.amount ?? null, a.params, plain);
          }
          what = lowerFirst(what.replace(/\.$/, ''));
          if (d.outcome === 'confirm') push(e, 'confirmed', `${who} confirmed: ${what}`, actor);
          else if (d.outcome === 'reject') {
            push(e, 'rejected', `${who} rejected Station's suggestion: ${what}`, actor);
          } else if (d.outcome === 'choose_alternative') {
            push(e, 'changed', `${who} chose another option: ${what}`, actor);
          } else push(e, 'changed', `${who} changed Station's suggestion: ${what}`, actor);
          break;
        }
        case 'ActionExecuted': {
          const a = ticket.actions.find((x) => x.id === e.payload.actionId);
          if (!a || a.tier !== 'safe_auto' || e.source === 'staff') break;
          push(
            e,
            'auto_done',
            `Station did this on its own: ${lowerFirst(
              actionSentence(a.type, a.amount?.amount ?? null, a.params, plain),
            )}`,
            STATION,
          );
          break;
        }
        default:
          break;
      }
    }
  }
  for (const v of input.learning.policyVersions) {
    const change = v.changes[0];
    if (!change) continue;
    const text =
      v.origin.kind === 'autonomy_promotion' && change.kind === 'action_tier'
        ? `Station may now do ${ACTION_GERUND[change.actionType]} on its own`
        : `Station learned a new rule: ${policyChangePlain(change)}`;
    items.push({
      id: `policy:${v.version}`,
      at: new Date(v.createdAt).toISOString(),
      ticketId: null,
      ticketTitle: null,
      kind: 'learned',
      text,
      actor: { type: 'staff', name: ctx.names.staff(v.approvedBy) ?? v.approvedBy },
    });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
};

export const agentSummary = (
  items: readonly AgentActivityItem[],
  waitingForYou: number,
  learning: LearningState,
  now: Date,
): AgentSummary => {
  const today = berlinDate(now);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const week = items.filter((i) => i.at >= weekAgo);
  const decided = week.filter(
    (i) => i.kind === 'confirmed' || i.kind === 'changed' || i.kind === 'rejected',
  );
  return {
    autoHandledToday: items.filter(
      (i) => i.kind === 'auto_done' && berlinDate(new Date(i.at)) === today,
    ).length,
    waitingForYou,
    confirmedRate7d:
      decided.length === 0
        ? null
        : Math.round((decided.filter((i) => i.kind === 'confirmed').length / decided.length) * 100) /
          100,
    proposals7d: week.filter((i) => i.kind === 'proposed').length,
    learnedRules: learning.policyVersions.length,
  };
};
