import type { ActorRef, TimelineEntry, TimelineKind } from '@arbio-station/api-client/contracts';
import {
  type ArbioDataSource,
  actionSentence,
  type Case,
  type CaseEvent,
  type CoreConfig,
  cleanText,
  defaultConfig,
  type PlainContext,
  type Proposal,
  plainProposal,
  stepsSentence,
  TEAM_LABEL,
  type TeamId,
} from '@arbio-station/tickets';

/**
 * A ticket's events as a plain-language timeline (TicketDetail.timeline), oldest first.
 * Labels are English sentences with the actor's name ("Myron confirmed: move Anna to …",
 * "Station opened the ticket from a voice call", "Anna accepted the move"); `eventType` lets
 * the UI translate known types. Free text comes from events, which the core redacted before
 * they were written (no codes); guest first names come from the PMS for staff only.
 */

const STATUS_LABEL: Readonly<Record<string, string>> = {
  open: 'Open',
  in_progress: 'In progress',
  awaiting_approval: 'Awaiting approval',
  waiting_on_guest: 'Waiting on guest',
  waiting_on_external: 'Waiting on a partner',
  fix_reported: 'Fix reported',
  resolved_pending_guest_notice: 'Resolved (guest to be told)',
  closed: 'Closed',
  cancelled: 'Cancelled',
  merged: 'Merged',
};

const human = (s: string) => s.replaceAll('_', ' ');
const status = (s: string) => STATUS_LABEL[s] ?? human(s);
const cap = (s: string) => (s.length === 0 ? s : `${s[0]?.toUpperCase()}${s.slice(1)}`);
const lowerFirst = (s: string) =>
  s.length > 1 && /[A-Z][a-z]/.test(s.slice(0, 2)) ? `${s[0]?.toLowerCase()}${s.slice(1)}` : s;
const noStop = (s: string) => s.replace(/[.]$/, '');
const team = (t: string) => TEAM_LABEL[t as TeamId] ?? human(t);

export interface ActorNames {
  /** staffId → display name. */
  readonly staff: (staffId: string) => string | null;
  /** reservationId → guest first name. */
  readonly guest: (reservationId: string) => string | null;
}

export const actorRefOfEvent = (e: CaseEvent, names: ActorNames): ActorRef => {
  switch (e.source) {
    case 'staff':
      return {
        type: 'staff',
        id: e.actorId,
        name: (e.actorId && names.staff(e.actorId)) ?? e.actorId ?? 'Staff',
      };
    case 'guest':
      return {
        type: 'guest',
        id: e.actorId,
        name: (e.actorId && names.guest(e.actorId)) ?? 'Guest',
      };
    case 'bot':
      return { type: 'bot', id: e.actorId, name: 'Station' };
    case 'external_party':
      return { type: 'external', id: e.actorId, name: e.actorId ?? 'Partner' };
    default:
      return { type: 'system', id: null, name: 'System' };
  }
};

interface Line {
  readonly kind: TimelineKind;
  readonly label: string;
  readonly detail?: string | null;
  readonly subticketId?: string | null;
}

/** Data for plain sentences (unit and guest names); without it labels stay generic. */
export interface TimelinePlain {
  readonly data: ArbioDataSource;
  readonly now: Date;
  readonly config?: CoreConfig;
}

const NOTICE_TEXT: Readonly<Record<string, string>> = {
  first_response: 'a first answer',
  update: 'an update',
  offer: 'an offer',
  question: 'a question',
  resolution: 'the news that it is sorted',
};

const lineOf = (
  e: CaseEvent,
  c: Case,
  who: string,
  names: ActorNames,
  plain: PlainContext | null,
): Line | null => {
  const sub = (id: string) =>
    id === c.id ? null : (c.subtickets.find((t) => t.id === id)?.id ?? id);
  const staff = (id: string | null) => (id ? (names.staff(id) ?? id) : 'Someone');
  const guest = (rsv: string | null | undefined) =>
    (rsv ? names.guest(rsv) : null) ?? 'The guest';
  const action = (id: string) => c.actions.find((a) => a.id === id);
  const actionText = (id: string) => {
    const a = action(id);
    if (!a) return 'an action';
    return plain
      ? lowerFirst(actionSentence(a.type, a.amount?.amount ?? null, a.params, plain))
      : human(a.type);
  };
  const proposalText = (p: Proposal) =>
    plain ? lowerFirst(noStop(plainProposal(p, plain).headline)) : lowerFirst(p.title);
  const agent = e.source === 'bot' || e.source === 'system';
  const by = agent ? 'Station' : who;
  switch (e.type) {
    case 'CaseOpened': {
      const title = e.payload.title;
      if (e.source === 'staff') {
        return { kind: 'created', label: `${who} opened the ticket: ${title}` };
      }
      if (e.source === 'guest') return { kind: 'created', label: `${who} reported: ${title}` };
      if (c.origin.kind === 'detector') {
        return { kind: 'created', label: `Station opened the ticket after its own check: ${title}` };
      }
      const fromApp = c.linkedConversationIds.some((id) => id.startsWith('app-report:'));
      return {
        kind: 'created',
        label: `Station opened the ticket from ${fromApp ? 'the guest app' : 'a voice call'}: ${title}`,
      };
    }
    case 'FactsUpdated':
      return {
        kind: 'guest_message',
        label: `${by} added what the guest told us`,
        detail: e.payload.changed.length > 0 ? `Changed: ${e.payload.changed.join(', ')}` : null,
      };
    case 'StatusChanged':
      return {
        kind: 'status',
        label: agent
          ? `The ticket moved to ${status(e.payload.to)}`
          : `${who} moved the ticket to ${status(e.payload.to)}`,
        detail: e.payload.reason,
      };
    case 'PriorityChanged':
      return {
        kind: 'priority',
        label: `${by} set the priority to ${e.payload.to} (was ${e.payload.from})`,
        detail:
          e.payload.reasons.length > 0
            ? e.payload.reasons.map(cleanText).join(' ')
            : cleanText(e.payload.reason),
      };
    case 'TicketClaimed':
      return {
        kind: 'ownership',
        label: `${staff(e.payload.assignee)} took the ticket`,
        subticketId: sub(e.payload.ticketId),
      };
    case 'TicketReleased':
      return {
        kind: 'ownership',
        label: `${staff(e.payload.previousAssignee)} released the ticket`,
        detail: e.payload.reason,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverRequested':
      return {
        kind: 'handover',
        label: `${by} handed the ticket to ${team(e.payload.handover.toTeam)}`,
        detail: e.payload.handover.reason,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverAccepted':
      return {
        kind: 'handover',
        label: e.payload.assignee
          ? `${staff(e.payload.assignee)} accepted the handover for ${team(e.payload.owningTeam)}`
          : `${team(e.payload.owningTeam)} accepted the handover`,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverDeclined':
      return {
        kind: 'handover',
        label: `${who} declined the handover`,
        detail: e.payload.reason,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverEscalated':
      return {
        kind: 'handover',
        label: `Nobody accepted the handover in ${e.payload.waitedMinutes} min, so Station escalated it`,
        subticketId: sub(e.payload.ticketId),
      };
    case 'InternalNoteAdded':
      return { kind: 'note', label: `${by} added a note`, detail: e.payload.text };
    case 'GuestNotified': {
      const n = e.payload.notice;
      return {
        kind: 'guest_notified',
        label: `${by} sent ${guest(n.reservationId)} ${NOTICE_TEXT[n.kind] ?? 'a message'} (${n.channel})`,
      };
    }
    case 'NotificationAttempted': {
      const a = e.payload.attempt;
      const to = a.audience === 'guest' ? 'the guest' : 'the team';
      return {
        kind: a.audience === 'guest' ? 'guest_notified' : 'other',
        label: a.delivered
          ? `Station notified ${to} by ${a.channel}`
          : `Station could not notify ${to} (${human(a.reason ?? 'error')})`,
      };
    }
    case 'ProposalRecorded':
      return { kind: 'decision', label: `Station suggested: ${proposalText(e.payload.proposal)}` };
    case 'DecisionRecorded': {
      const d = e.payload.decision;
      let what = 'a suggestion';
      if (d.subject.kind === 'proposal') {
        const id = d.subject.proposalId;
        const p = c.proposals.find((x) => x.id === id);
        const alt =
          p && d.outcome === 'choose_alternative'
            ? p.alternatives.find((a) => a.id === d.optionId)
            : undefined;
        if (p && alt && plain) what = lowerFirst(stepsSentence(alt.steps, p.reasons, plain));
        else if (p) what = proposalText(p);
      } else {
        what = actionText(d.subject.actionId);
      }
      const verb =
        d.outcome === 'confirm'
          ? 'confirmed'
          : d.outcome === 'reject'
            ? 'rejected'
            : d.outcome === 'choose_alternative'
              ? 'chose another option'
              : 'changed and confirmed';
      return { kind: 'decision', label: `${who} ${verb}: ${what}`, detail: d.reason };
    }
    case 'ActionProposed':
      return {
        kind: 'action',
        label: `${by} proposed: ${actionText(e.payload.action.id)}`,
        detail: cleanText(e.payload.action.reason),
      };
    case 'ActionApproved':
      return { kind: 'action', label: `${who} approved: ${actionText(e.payload.actionId)}` };
    case 'ActionRejected':
      return {
        kind: 'action',
        label: `${who} rejected: ${actionText(e.payload.actionId)}`,
        detail: e.payload.reason,
      };
    case 'ActionExecuted':
      return {
        kind: 'action',
        label: `${by} did it: ${actionText(e.payload.actionId)}`,
        detail: e.payload.result,
      };
    case 'SubticketOpened':
      return {
        kind: 'subticket',
        label: `${by} opened a task for ${team(e.payload.subticket.owningTeam)}: ${cleanText(
          e.payload.subticket.description,
        )}`,
        subticketId: e.payload.subticket.id,
      };
    case 'SubticketCompleted':
      return {
        kind: 'subticket',
        label: `${by} finished the task`,
        detail: e.payload.outcome,
        subticketId: e.payload.subticketId,
      };
    case 'SubticketCancelled':
      return {
        kind: 'subticket',
        label: `${by} cancelled the task`,
        detail: e.payload.reason,
        subticketId: e.payload.subticketId,
      };
    case 'SubticketStatusChanged':
      return {
        kind: 'subticket',
        label: agent
          ? `The task is now ${human(e.payload.to)}`
          : `${who} moved the task to ${human(e.payload.to)}`,
        detail: e.payload.reason,
        subticketId: e.payload.subticketId,
      };
    case 'ConversationLinked':
      return { kind: 'conversation', label: `${by} linked a conversation` };
    case 'AttachmentAdded':
      return {
        kind: 'attachment',
        label: `${who} added a ${e.payload.kind === 'photo' ? 'photo' : 'file'}`,
      };
    case 'ExternalPartyReported':
      return {
        kind: 'external',
        label: `${e.payload.report.party.name} reported: ${human(e.payload.report.outcome.kind)}`,
        detail: e.payload.report.text,
      };
    case 'FixReported':
      return { kind: 'status', label: `${by} reported it fixed`, detail: e.payload.text };
    case 'FixConfirmed':
      return {
        kind: 'status',
        label:
          e.payload.by === 'guest'
            ? `${guest(e.payload.reservationId)} confirmed it works again`
            : e.payload.by === 'staff'
              ? `${who} confirmed it works again`
              : 'Fixed together with the building incident',
      };
    case 'FixDisputed':
      return {
        kind: 'guest_message',
        label: `${guest(e.payload.reservationId)} says it is still broken`,
        detail: e.payload.text,
      };
    case 'GuestAnswered': {
      const a = e.payload.actionId ? action(e.payload.actionId) : undefined;
      const what =
        a?.type === 'relocate_guest'
          ? 'the move'
          : a?.type === 'book_hotel'
            ? 'the hotel'
            : a?.type === 'offer_compensation'
              ? 'the compensation'
              : 'the offer';
      return {
        kind: 'guest_message',
        label: `${guest(e.payload.reservationId)} ${
          e.payload.answer === 'accepts' ? 'accepted' : 'declined'
        } ${what}`,
        detail: e.payload.text,
      };
    }
    case 'CaseReopened':
      return { kind: 'status', label: `${by} reopened the ticket`, detail: e.payload.reason };
    case 'CaseCancelled':
      return { kind: 'status', label: `${by} cancelled the ticket`, detail: e.payload.reason };
    case 'SlaDueSoon':
      return { kind: 'other', label: 'The answer time runs out soon' };
    case 'SlaBreached':
      return { kind: 'other', label: 'The answer time ran out' };
    case 'WarningRaised':
      return { kind: 'other', label: `Station warns: ${cleanText(e.payload.warning.message)}` };
    case 'ExpectedResolutionChanged':
      return {
        kind: 'other',
        label: `${by} changed the expected fix time`,
        detail: e.payload.reason,
      };
    case 'JobChangeRecorded':
      return {
        kind: 'other',
        label: `Cleaning job ${e.payload.jobId}: ${human(e.payload.change)}`,
        detail: e.payload.note,
      };
    case 'PolicyEvaluated':
      return e.payload.allowed
        ? null
        : {
            kind: 'other',
            label: `Not allowed for ${who}: ${human(e.payload.rule)}`,
            detail: e.payload.reason,
          };
    // Internal bookkeeping: not shown.
    case 'ChildTicketUpdated':
    case 'ParentTicketUpdated':
    case 'ActionApprovalAdded':
    case 'GuestUpdateDue':
      return null;
    default:
      return {
        kind: 'other',
        label: cap(human(e.type.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase())),
      };
  }
};

export const timelineOf = (
  events: readonly CaseEvent[],
  c: Case,
  names: ActorNames,
  plain?: TimelinePlain,
): TimelineEntry[] => {
  const ctx: PlainContext | null = plain
    ? { ticket: c, data: plain.data, now: plain.now, config: plain.config ?? defaultConfig }
    : null;
  const out: TimelineEntry[] = [];
  for (const e of events) {
    const actor = actorRefOfEvent(e, names);
    const who = actor.type === 'system' ? 'Station' : actor.name;
    const line = lineOf(e, c, who, names, ctx);
    if (!line) continue;
    out.push({
      id: `${e.caseId}:${e.seq}`,
      at: new Date(e.occurredAt).toISOString(),
      kind: line.kind,
      eventType: e.type,
      label: line.label,
      detail: line.detail ?? null,
      actor,
      subticketId: line.subticketId ?? null,
    });
  }
  return out;
};
