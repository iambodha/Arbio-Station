import type { ActorRef, TimelineEntry, TimelineKind } from '@arbio-station/api-client/contracts';
import type { Case, CaseEvent } from '@arbio-station/tickets';

/**
 * A ticket's events as a plain-language timeline (TicketDetail.timeline), oldest first.
 * Labels are English; `eventType` lets the UI translate known types. Text comes from events,
 * which the core redacted before they were written (no codes, no guest names).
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

const lineOf = (e: CaseEvent, c: Case): Line | null => {
  const sub = (id: string) =>
    id === c.id ? null : (c.subtickets.find((t) => t.id === id)?.id ?? id);
  switch (e.type) {
    case 'CaseOpened':
      return { kind: 'created', label: `Ticket opened: ${e.payload.title}` };
    case 'FactsUpdated':
      return {
        kind: 'guest_message',
        label: 'The guest told us more',
        detail: e.payload.changed.length > 0 ? `Changed: ${e.payload.changed.join(', ')}` : null,
      };
    case 'StatusChanged':
      return {
        kind: 'status',
        label: `Status changed from ${status(e.payload.from)} to ${status(e.payload.to)}`,
        detail: e.payload.reason,
      };
    case 'PriorityChanged':
      return {
        kind: 'priority',
        label: `Priority changed from ${e.payload.from} to ${e.payload.to}`,
        detail: e.payload.reasons.length > 0 ? e.payload.reasons.join('; ') : e.payload.reason,
      };
    case 'TicketClaimed':
      return {
        kind: 'ownership',
        label: `Claimed by ${e.payload.assignee}`,
        subticketId: sub(e.payload.ticketId),
      };
    case 'TicketReleased':
      return {
        kind: 'ownership',
        label: `Released by ${e.payload.previousAssignee}`,
        detail: e.payload.reason,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverRequested':
      return {
        kind: 'handover',
        label: `Handover to ${human(e.payload.handover.toTeam)} requested`,
        detail: e.payload.handover.reason,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverAccepted':
      return {
        kind: 'handover',
        label: `Handover accepted by ${human(e.payload.owningTeam)}`,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverDeclined':
      return {
        kind: 'handover',
        label: 'Handover declined',
        detail: e.payload.reason,
        subticketId: sub(e.payload.ticketId),
      };
    case 'HandoverEscalated':
      return {
        kind: 'handover',
        label: `Handover not accepted after ${e.payload.waitedMinutes} min: escalated`,
        subticketId: sub(e.payload.ticketId),
      };
    case 'InternalNoteAdded':
      return { kind: 'note', label: 'Internal note', detail: e.payload.text };
    case 'GuestNotified':
      return {
        kind: 'guest_notified',
        label: `Guest informed (${human(e.payload.notice.kind)}, ${e.payload.notice.channel})`,
      };
    case 'NotificationAttempted': {
      const a = e.payload.attempt;
      const who = a.audience === 'guest' ? 'guest' : 'staff';
      return {
        kind: a.audience === 'guest' ? 'guest_notified' : 'other',
        label: a.delivered
          ? `Notification sent to ${who} (${a.channel})`
          : `Notification to ${who} not sent (${human(a.reason ?? 'error')})`,
      };
    }
    case 'ProposalRecorded':
      return { kind: 'decision', label: `Proposal: ${e.payload.proposal.title}` };
    case 'DecisionRecorded':
      return {
        kind: 'decision',
        label: `Decision: ${human(e.payload.decision.outcome)}`,
        detail: e.payload.decision.reason,
      };
    case 'ActionProposed':
      return {
        kind: 'action',
        label: `Action proposed: ${human(e.payload.action.type)}`,
        detail: e.payload.action.reason,
      };
    case 'ActionApproved':
      return { kind: 'action', label: 'Action approved' };
    case 'ActionRejected':
      return { kind: 'action', label: 'Action rejected', detail: e.payload.reason };
    case 'ActionExecuted':
      return { kind: 'action', label: 'Action done', detail: e.payload.result };
    case 'SubticketOpened':
      return {
        kind: 'subticket',
        label: `Task for ${human(e.payload.subticket.owningTeam)}: ${e.payload.subticket.description}`,
        subticketId: e.payload.subticket.id,
      };
    case 'SubticketCompleted':
      return {
        kind: 'subticket',
        label: 'Task done',
        detail: e.payload.outcome,
        subticketId: e.payload.subticketId,
      };
    case 'SubticketCancelled':
      return {
        kind: 'subticket',
        label: 'Task cancelled',
        detail: e.payload.reason,
        subticketId: e.payload.subticketId,
      };
    case 'SubticketStatusChanged':
      return {
        kind: 'subticket',
        label: `Task ${human(e.payload.from)} → ${human(e.payload.to)}`,
        detail: e.payload.reason,
        subticketId: e.payload.subticketId,
      };
    case 'ConversationLinked':
      return { kind: 'conversation', label: 'Conversation linked' };
    case 'AttachmentAdded':
      return {
        kind: 'attachment',
        label: e.payload.kind === 'photo' ? 'Photo added' : 'File added',
      };
    case 'ExternalPartyReported':
      return {
        kind: 'external',
        label: `${e.payload.report.party.name}: ${human(e.payload.report.outcome.kind)}`,
        detail: e.payload.report.text,
      };
    case 'FixReported':
      return { kind: 'status', label: 'Fix reported', detail: e.payload.text };
    case 'FixConfirmed':
      return { kind: 'status', label: `Fix confirmed by ${human(e.payload.by)}` };
    case 'FixDisputed':
      return {
        kind: 'guest_message',
        label: 'The guest says it is still broken',
        detail: e.payload.text,
      };
    case 'GuestAnswered':
      return {
        kind: 'guest_message',
        label: `The guest ${e.payload.answer === 'accepts' ? 'accepted' : 'declined'}`,
        detail: e.payload.text,
      };
    case 'CaseReopened':
      return { kind: 'status', label: 'Ticket reopened', detail: e.payload.reason };
    case 'CaseCancelled':
      return { kind: 'status', label: 'Ticket cancelled', detail: e.payload.reason };
    case 'SlaDueSoon':
      return { kind: 'other', label: 'Due soon' };
    case 'SlaBreached':
      return { kind: 'other', label: 'Overdue' };
    case 'WarningRaised':
      return { kind: 'other', label: `Warning: ${e.payload.warning.message}` };
    case 'ExpectedResolutionChanged':
      return { kind: 'other', label: 'Expected fix time changed', detail: e.payload.reason };
    case 'JobChangeRecorded':
      return {
        kind: 'other',
        label: `Job ${e.payload.jobId} ${human(e.payload.change)}`,
        detail: e.payload.note,
      };
    case 'PolicyEvaluated':
      return e.payload.allowed
        ? null
        : {
            kind: 'other',
            label: `Not allowed: ${human(e.payload.rule)}`,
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
        label: human(e.type.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()),
      };
  }
};

export const timelineOf = (
  events: readonly CaseEvent[],
  c: Case,
  names: ActorNames,
): TimelineEntry[] => {
  const out: TimelineEntry[] = [];
  for (const e of events) {
    const line = lineOf(e, c);
    if (!line) continue;
    out.push({
      id: `${e.caseId}:${e.seq}`,
      at: new Date(e.occurredAt).toISOString(),
      kind: line.kind,
      eventType: e.type,
      label: line.label,
      detail: line.detail ?? null,
      actor: actorRefOfEvent(e, names),
      subticketId: line.subticketId ?? null,
    });
  }
  return out;
};
