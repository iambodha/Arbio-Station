import type { AffectedReservation, Case, Subticket } from '../domain/case.js';
import type { CaseEvent } from '../domain/events.js';
import { decodeBlockReason } from './blockers.js';
import { deriveGuestFacingStatus, deriveWaitingOn } from './queries.js';
import {
  deriveBlockingChild,
  deriveChildren,
  deriveNextActor,
  deriveSubticketNextActor,
  handoverEscalationStep,
  shiftEndStep,
} from './tree.js';

/**
 * evolve(state, event) → state. Pure and total over valid streams: it never decides
 * anything, it only applies facts. Derived fields (waitingOn, guestFacingStatus) are
 * recomputed after every event so they can never drift from the status.
 */
export const evolve = (state: Case | null, event: CaseEvent): Case => {
  if (event.type === 'CaseOpened') {
    if (state) throw new Error(`Case ${event.caseId} was already opened`);
    return finalize(opened(event), event);
  }
  if (!state) throw new Error(`Event ${event.type} for ${event.caseId} before CaseOpened`);
  return finalize(apply(state, event), event);
};

/** Rebuilds a case from its events. Same events, same case: always. */
export const replay = (events: readonly CaseEvent[]): Case | null =>
  events.reduce<Case | null>((state, e) => evolve(state, e), null);

const uniq = <T>(items: readonly T[]): T[] => [...new Set(items)];

const mergeReservations = (
  current: readonly AffectedReservation[],
  added: readonly AffectedReservation[],
): AffectedReservation[] => {
  const out = [...current];
  for (const r of added) if (!out.some((x) => x.reservationId === r.reservationId)) out.push(r);
  return out;
};

/**
 * Shift-end prompts are open prompts, not history (the events are the history): once the
 * ticket changes hands they no longer apply.
 */
const dropShiftPrompts = (c: Case, ticketId: string): Case =>
  ticketId === c.id
    ? { ...c, shiftEndPrompt: null }
    : {
        ...c,
        subtickets: c.subtickets.map((t) =>
          t.id === ticketId ? { ...t, shiftEndPrompt: null } : t,
        ),
      };

/** Applies a change to the root ticket or to one of its subtickets, by id. */
const onTicket = (
  c: Case,
  ticketId: string,
  root: (c: Case) => Case,
  sub: (t: Subticket) => Subticket,
): Case =>
  ticketId === c.id
    ? root(c)
    : { ...c, subtickets: c.subtickets.map((t) => (t.id === ticketId ? sub(t) : t)) };

const finalize = (c: Case, e: CaseEvent): Case => {
  const subtickets = c.subtickets.map((t) => ({ ...t, nextActor: deriveSubticketNextActor(t, c) }));
  const next: Case = {
    ...c,
    subtickets,
    updatedAt: e.occurredAt,
    version: e.seq,
    firedTimers: e.timerKey ? [...c.firedTimers, e.timerKey] : c.firedTimers,
  };
  const children = deriveChildren(next);
  const withTree: Case = { ...next, children, blockingChild: deriveBlockingChild(children) };
  return {
    ...withTree,
    waitingOn: deriveWaitingOn(withTree),
    guestFacingStatus: deriveGuestFacingStatus(withTree),
    nextActor: deriveNextActor(withTree),
  };
};

const opened = (e: Extract<CaseEvent, { type: 'CaseOpened' }>): Case => {
  const p = e.payload;
  return {
    id: e.caseId,
    problemId: `prb_${e.caseId
      .replace(/[^a-z0-9]/g, '')
      .slice(-32)
      .padStart(8, '0')}`,
    ticketKind: p.ticketKind,
    title: p.title,
    category: p.category,
    priority: p.priority,
    scope: p.scope,
    refs: p.refs,
    affectedReservations: p.affectedReservations,
    owningTeam: p.owningTeam,
    assignee: null,
    pendingHandover: null,
    shiftEndPrompt: null,
    guestOwnerTeam: p.guestOwnerTeam,
    guestVisibility: p.guestVisibility,
    linkedConversationIds: p.linkedConversationIds,
    parentId: null,
    parent: null,
    childCaseIds: [],
    childCases: [],
    children: [],
    blockingChild: null,
    nextActor: {
      kind: 'team',
      id: p.owningTeam,
      team: p.owningTeam,
      reason: p.title,
      dueAt: p.dueAt,
      ticketId: e.caseId,
    },
    status: 'open',
    waitingOn: 'team',
    waitingReason: p.waitingReason,
    dueAt: p.dueAt,
    expectedResolutionAt: p.expectedResolutionAt,
    expectedResolutionPrecision: 'time',
    isBuildingEmergency: p.isBuildingEmergency,
    origin: p.origin,
    facts: p.facts,
    factsHistory:
      p.facts && p.extractionId
        ? [{ extractionId: p.extractionId, at: e.occurredAt, facts: p.facts, changed: [] }]
        : [],
    subtickets: [],
    actions: [],
    ownerConsents: [],
    internalNotes: [],
    proposals: [],
    decisions: [],
    guestNotices: [],
    externalReports: [],
    reservationChanges: [],
    linkedJobIds: [],
    warnings: [],
    escalations: [],
    fix: { reportedAt: null, reportedBy: null, confirmedAt: null, confirmedBy: null },
    firedTimers: [],
    priorityReasons: [],
    guestFacingStatus: 'received',
    createdAt: e.occurredAt,
    updatedAt: e.occurredAt,
    version: 0,
  };
};

const apply = (c: Case, e: CaseEvent): Case => {
  switch (e.type) {
    case 'CaseOpened':
      return c;
    case 'FactsUpdated':
      return {
        ...c,
        facts: e.payload.facts,
        title: e.payload.title,
        category: e.payload.category,
        factsHistory: [
          ...c.factsHistory,
          {
            extractionId: e.payload.extractionId,
            at: e.occurredAt,
            facts: e.payload.facts,
            changed: e.payload.changed,
          },
        ],
      };
    case 'PriorityChanged':
      return {
        ...c,
        priority: e.payload.to,
        priorityReasons: [...e.payload.reasons],
        dueAt: e.payload.dueAt,
      };
    case 'SubticketOpened':
      return {
        ...c,
        subtickets: [...c.subtickets, e.payload.subticket],
        linkedJobIds:
          e.payload.subticket.jobId !== null
            ? uniq([...c.linkedJobIds, e.payload.subticket.jobId])
            : c.linkedJobIds,
      };
    case 'SubticketStatusChanged': {
      const to = e.payload.to;
      // Old streams encoded the blocker in the reason; new events carry it as a field.
      const blocker =
        to === 'blocked'
          ? (e.payload.blockedBy ?? decodeBlockReason(e.payload.reason)?.blocker ?? null)
          : null;
      return {
        ...c,
        subtickets: c.subtickets.map((t) =>
          t.id === e.payload.subticketId
            ? {
                ...t,
                status: to,
                // Leaving "blocked" (start, unblock) clears the blocker.
                blockedBy: to === 'blocked' ? (blocker ?? t.blockedBy) : null,
              }
            : t,
        ),
      };
    }
    case 'TicketClaimed':
      return onTicket(
        dropShiftPrompts(c, e.payload.ticketId),
        e.payload.ticketId,
        (r) => ({ ...r, assignee: e.payload.assignee }),
        (t) => ({ ...t, assignee: e.payload.assignee }),
      );
    case 'TicketReleased':
      return onTicket(
        dropShiftPrompts(c, e.payload.ticketId),
        e.payload.ticketId,
        (r) => ({ ...r, assignee: null }),
        (t) => ({ ...t, assignee: null }),
      );
    case 'HandoverRequested':
      return onTicket(
        c,
        e.payload.ticketId,
        (r) => ({ ...r, pendingHandover: e.payload.handover }),
        (t) => ({ ...t, pendingHandover: e.payload.handover }),
      );
    case 'HandoverAccepted':
      return onTicket(
        dropShiftPrompts(c, e.payload.ticketId),
        e.payload.ticketId,
        (r) => ({
          ...r,
          owningTeam: e.payload.owningTeam,
          assignee: e.payload.assignee,
          pendingHandover: null,
        }),
        (t) => ({
          ...t,
          owningTeam: e.payload.owningTeam,
          assignee: e.payload.assignee,
          pendingHandover: null,
          handovers: [
            ...t.handovers,
            {
              from: t.pendingHandover?.fromTeam ?? t.owningTeam,
              to: e.payload.owningTeam,
              at: e.occurredAt,
              reason: t.pendingHandover?.reason ?? 'handover accepted',
            },
          ],
        }),
      );
    case 'HandoverDeclined':
      return onTicket(
        c,
        e.payload.ticketId,
        (r) => ({ ...r, pendingHandover: null }),
        (t) => ({ ...t, pendingHandover: null }),
      );
    case 'HandoverEscalated': {
      const escalated = onTicket(
        c,
        e.payload.ticketId,
        (r) =>
          r.pendingHandover
            ? {
                ...r,
                pendingHandover: {
                  ...r.pendingHandover,
                  escalatedAt: e.occurredAt,
                  escalatedTo: e.payload.escalatedTo,
                },
              }
            : r,
        (t) =>
          t.pendingHandover
            ? {
                ...t,
                pendingHandover: {
                  ...t.pendingHandover,
                  escalatedAt: e.occurredAt,
                  escalatedTo: e.payload.escalatedTo,
                },
              }
            : t,
      );
      return {
        ...escalated,
        escalations: [
          ...escalated.escalations,
          {
            step: handoverEscalationStep(e.payload.escalatedTo),
            at: e.occurredAt,
            ref: e.payload.handoverId,
            reason: e.payload.escalatedTo.reason,
          },
        ],
      };
    }
    case 'ShiftEndPrompted': {
      const prompt = { assignee: e.payload.assignee, offDutyAt: e.payload.offDutyAt };
      const withPrompt = onTicket(
        c,
        e.payload.ticketId,
        (r) => ({ ...r, shiftEndPrompt: prompt }),
        (t) => ({ ...t, shiftEndPrompt: prompt }),
      );
      return {
        ...withPrompt,
        escalations: [
          ...c.escalations,
          {
            step: shiftEndStep(e.payload.assignee),
            at: e.payload.offDutyAt,
            ref: e.payload.ticketId,
            reason: `Shift of ${e.payload.assignee} ends: hand over`,
          },
        ],
      };
    }
    case 'AccessCodeReleased':
      return {
        ...c,
        actions: c.actions.map((a) =>
          a.id === e.payload.actionId
            ? {
                ...a,
                state: 'executed',
                executedAt: e.occurredAt,
                executedBy: { source: e.source, actorId: e.actorId },
              }
            : a,
        ),
      };
    case 'AttachedToIncident':
      return { ...c, parentId: e.payload.incidentId };
    case 'ChildTicketUpdated': {
      const child = e.payload.child;
      const exists = c.childCases.some((x) => x.id === child.id);
      return {
        ...c,
        childCaseIds: uniq([...c.childCaseIds, child.id]),
        childCases: exists
          ? c.childCases.map((x) => (x.id === child.id ? child : x))
          : [...c.childCases, child],
      };
    }
    case 'ParentTicketUpdated':
      return { ...c, parent: e.payload.parent };
    case 'ProposalRecorded':
      return { ...c, proposals: [...c.proposals, e.payload.proposal] };
    case 'DecisionRecorded':
      return { ...c, decisions: [...c.decisions, e.payload.decision] };
    case 'SubticketCompleted':
      return {
        ...c,
        subtickets: c.subtickets.map((t) =>
          t.id === e.payload.subticketId
            ? {
                ...t,
                status: 'done',
                blockedBy: null,
                completedAt: e.occurredAt,
                outcome: e.payload.outcome,
              }
            : t,
        ),
      };
    case 'SubticketCancelled':
      return {
        ...c,
        subtickets: c.subtickets.map((t) =>
          t.id === e.payload.subticketId
            ? {
                ...t,
                status: 'cancelled',
                blockedBy: null,
                completedAt: e.occurredAt,
                outcome: e.payload.reason,
              }
            : t,
        ),
      };
    case 'StatusChanged':
      return { ...c, status: e.payload.to };
    case 'InternalNoteAdded':
      return {
        ...c,
        internalNotes: [
          ...c.internalNotes,
          {
            id: e.payload.noteId,
            at: e.occurredAt,
            text: e.payload.text,
            author: { source: e.source, actorId: e.actorId },
          },
        ],
      };
    case 'PolicyEvaluated':
      return c;
    case 'ActionProposed':
      return { ...c, actions: [...c.actions, e.payload.action] };
    case 'ActionApprovalAdded':
      return {
        ...c,
        actions: c.actions.map((a) =>
          a.id === e.payload.actionId
            ? { ...a, approvals: [...a.approvals, e.payload.approval] }
            : a,
        ),
      };
    case 'ActionApproved':
      return {
        ...c,
        actions: c.actions.map((a) =>
          a.id === e.payload.actionId
            ? {
                ...a,
                state: 'approved',
                decidedAt: e.occurredAt,
                amount: e.payload.amount ?? a.amount,
              }
            : a,
        ),
      };
    case 'ActionRejected':
      return {
        ...c,
        actions: c.actions.map((a) =>
          a.id === e.payload.actionId
            ? { ...a, state: 'rejected', decidedAt: e.occurredAt, rejectedReason: e.payload.reason }
            : a,
        ),
      };
    case 'ActionAuthorized':
    case 'ActionExecutionStarted':
      return c;
    case 'ActionExecuted':
    case 'ActionExecutionConfirmed':
      return {
        ...c,
        actions: c.actions.map((a) =>
          a.id === e.payload.actionId
            ? {
                ...a,
                state: 'executed',
                executedAt: e.occurredAt,
                executedBy: { source: e.source, actorId: e.actorId },
                ...('proof' in e.payload ? { executionProof: e.payload.proof } : {}),
              }
            : a,
        ),
      };
    case 'ApprovalRerouted':
      return {
        ...c,
        actions: c.actions.map((a) =>
          a.id === e.payload.actionId
            ? { ...a, requiredApprover: e.payload.to, amount: e.payload.amount ?? a.amount }
            : a,
        ),
      };
    case 'ApproverUnavailable':
      return c;
    case 'OwnerConsentRequested':
      return {
        ...c,
        ownerConsents: [...c.ownerConsents, e.payload.consent],
        actions: c.actions.map((a) =>
          a.id === e.payload.consent.actionId ? { ...a, consentId: e.payload.consent.id } : a,
        ),
      };
    case 'OwnerReplyRecorded': {
      const p = e.payload;
      return {
        ...c,
        ownerConsents: c.ownerConsents.map((x) => {
          if (x.id !== p.consentId) return x;
          const replies = [
            ...x.replies,
            { at: e.occurredAt, reply: p.reply, channel: p.channel, written: p.written },
          ];
          if (p.reply === 'granted' && p.written) {
            return { ...x, replies, status: 'granted', decidedAt: e.occurredAt };
          }
          if (p.reply === 'declined')
            return { ...x, replies, status: 'declined', decidedAt: e.occurredAt };
          return {
            ...x,
            replies,
            ownerUnavailableUntil: p.unavailableUntil ?? x.ownerUnavailableUntil,
          };
        }),
      };
    }
    case 'OwnerConsentOverridden':
      // Subtickets blocked by this consent are unblocked by decide (SubticketStatusChanged).
      return {
        ...c,
        ownerConsents: c.ownerConsents.map((x) =>
          x.id === e.payload.consentId
            ? { ...x, status: 'overridden', decidedAt: e.occurredAt }
            : x,
        ),
      };
    case 'ConversationLinked':
      return {
        ...c,
        linkedConversationIds: uniq([...c.linkedConversationIds, e.payload.conversationId]),
      };
    case 'ReservationLinked': {
      const r = e.payload.reservation;
      return {
        ...c,
        affectedReservations: mergeReservations(c.affectedReservations, [r]),
        refs: {
          ...c.refs,
          reservationIds: uniq([...c.refs.reservationIds, r.reservationId]),
          unitIds: uniq([...c.refs.unitIds, r.unitId]),
        },
      };
    }
    case 'MergedIntoIncident':
      return { ...c, parentId: e.payload.incidentId };
    case 'ChildCaseAttached':
      return {
        ...c,
        childCaseIds: uniq([...c.childCaseIds, e.payload.childCaseId]),
        affectedReservations: mergeReservations(c.affectedReservations, e.payload.reservations),
        linkedConversationIds: uniq([...c.linkedConversationIds, ...e.payload.conversationIds]),
        refs: {
          ...c.refs,
          reservationIds: uniq([
            ...c.refs.reservationIds,
            ...e.payload.reservations.map((r) => r.reservationId),
          ]),
          unitIds: uniq([...c.refs.unitIds, ...e.payload.unitIds]),
        },
      };
    case 'GuestNotified':
      return { ...c, guestNotices: [...c.guestNotices, e.payload.notice] };
    case 'FixReported':
      return {
        ...c,
        fix: { ...c.fix, reportedAt: e.occurredAt, reportedBy: e.payload.by },
        waitingReason: null,
      };
    case 'FixConfirmed':
      return {
        ...c,
        fix: {
          reportedAt: c.fix.reportedAt ?? e.occurredAt,
          reportedBy: c.fix.reportedBy ?? { source: e.source, actorId: e.actorId },
          confirmedAt: e.occurredAt,
          confirmedBy: e.payload.by,
        },
        waitingReason: null,
      };
    case 'FixDisputed':
    case 'GuestAnswered':
      return c;
    case 'ExternalPartyReported': {
      const report = e.payload.report;
      const o = report.outcome;
      const base = { ...c, externalReports: [...c.externalReports, report] };
      if (o.kind === 'plan') {
        return {
          ...base,
          expectedResolutionAt: o.eta,
          expectedResolutionPrecision: o.etaPrecision,
          waitingReason:
            report.party.kind === 'building_management'
              ? 'building_management'
              : 'technician_visit',
        };
      }
      if (o.kind === 'needs_part') {
        return {
          ...base,
          expectedResolutionAt: o.eta,
          expectedResolutionPrecision: o.etaPrecision,
          waitingReason: 'spare_part',
        };
      }
      return base;
    }
    case 'ExpectedResolutionChanged':
      return {
        ...c,
        expectedResolutionAt: e.payload.at,
        expectedResolutionPrecision: e.payload.precision,
        waitingReason: e.payload.waitingReason,
      };
    case 'ReservationChangeRecorded':
      return { ...c, reservationChanges: [...c.reservationChanges, e.payload.change] };
    case 'JobLinked':
      return {
        ...c,
        linkedJobIds: uniq([...c.linkedJobIds, e.payload.jobId]),
        subtickets: c.subtickets.map((t) =>
          t.id === e.payload.subticketId ? { ...t, jobId: e.payload.jobId } : t,
        ),
      };
    case 'JobChangeRecorded':
      return { ...c, linkedJobIds: uniq([...c.linkedJobIds, e.payload.jobId]) };
    case 'WarningRaised':
      return { ...c, warnings: [...c.warnings, e.payload.warning] };
    case 'CaseReopened':
      return {
        ...c,
        fix: { reportedAt: null, reportedBy: null, confirmedAt: null, confirmedBy: null },
      };
    case 'CaseCancelled':
    case 'SlaDueSoon':
    case 'SlaBreached':
    case 'GuestUpdateDue':
      return c;
    case 'EscalationStepReached':
      return {
        ...c,
        escalations: [
          ...c.escalations,
          { step: e.payload.step, at: e.occurredAt, ref: e.payload.ref, reason: e.payload.reason },
        ],
      };
  }
};
