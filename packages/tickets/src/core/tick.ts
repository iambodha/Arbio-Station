import { type CoreConfig, defaultConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Case } from '../domain/case.js';
import { SYSTEM_ACTOR } from '../domain/common.js';
import type { CaseEvent } from '../domain/events.js';
import { isTerminal } from '../domain/status.js';
import type { NextActor, PendingHandover } from '../domain/tree.js';
import type { IdGenerator } from '../shared/ids.js';
import { addMinutes, iso, minutesBetween, toLocal } from '../shared/time.js';
import { canTakeWork, nextRegularStart } from './availability.js';
import { buildSubticket } from './decide.js';
import { requestHandover } from './decide-tree.js';
import { Draft } from './draft.js';
import { compensationLimitOf } from './policy.js';
import {
  firstResponseMet,
  lastNoticeFor,
  latestPlan,
  pendingApprovals,
  regionTeamOf,
} from './queries.js';
import { isOnDuty, shiftEndToPrompt } from './shift.js';
import { hasLiveChildCases, isOpenSubticket } from './tree.js';

export interface TickOptions {
  readonly ids: IdGenerator;
  readonly config?: CoreConfig;
}

interface TickContext {
  readonly now: Date;
  readonly data: ArbioDataSource;
  readonly ids: IdGenerator;
  readonly config: CoreConfig;
}

const reached = (now: Date, at: Date): boolean => now.getTime() >= at.getTime();

/**
 * tick(now, state, data) → events. Time-based rules. Each rule fires once per timer key, so
 * calling tick every minute or once an hour gives the same events (for the same instants).
 */
export const tick = (
  now: Date,
  state: Case,
  data: ArbioDataSource,
  opts: TickOptions,
): readonly CaseEvent[] => {
  if (isTerminal(state.status)) return [];
  const ctx: TickContext = { now, data, ids: opts.ids, config: opts.config ?? defaultConfig };
  const draft = new Draft(state, state.id, SYSTEM_ACTOR, iso(now));
  const fire = (key: string, effect: (key: string) => void) => {
    if (!draft.state.firedTimers.includes(key)) effect(key);
  };
  caseSla(draft, ctx, fire);
  taskSla(draft, ctx, fire);
  buildingEmergency(draft, ctx, fire);
  ownerConsentEscalation(draft, ctx, fire);
  approverRouting(draft, ctx, fire);
  taskRouting(draft, ctx, fire);
  handoverEscalation(draft, ctx, fire);
  shiftEnd(draft, ctx, fire);
  return draft.events;
};

type Fire = (key: string, effect: (key: string) => void) => void;

interface OwnedTicket {
  readonly id: string;
  readonly assignee: string | null;
  readonly pendingHandover: PendingHandover | null;
}

/** The root ticket and its open subtickets: everything ownership rules look at. */
const ownedTickets = (c: Case): readonly OwnedTicket[] => [
  { id: c.id, assignee: c.assignee, pendingHandover: c.pendingHandover },
  ...c.subtickets.filter(isOpenSubticket),
];

/** HOW_WE_WORK "How fast": first response due soon / breached. */
const caseSla = (draft: Draft, ctx: TickContext, fire: Fire) => {
  const c = draft.state;
  if (!c.dueAt || firstResponseMet(c)) return;
  const due = new Date(c.dueAt);
  if (reached(ctx.now, due)) {
    fire(`sla_breached:case:${c.dueAt}`, (timerKey) =>
      draft.emit(
        'SlaBreached',
        { target: 'ticket', subticketId: null, dueAt: c.dueAt ?? iso(due) },
        { timerKey },
      ),
    );
  } else if (reached(ctx.now, addMinutes(due, -ctx.config.dueSoonMinutes[c.priority]))) {
    fire(`sla_due_soon:case:${c.dueAt}`, (timerKey) =>
      draft.emit(
        'SlaDueSoon',
        { target: 'ticket', subticketId: null, dueAt: c.dueAt ?? iso(due) },
        { timerKey },
      ),
    );
  }
};

const taskSla = (draft: Draft, ctx: TickContext, fire: Fire) => {
  for (const t of draft.state.subtickets) {
    if (!isOpenSubticket(t) || !t.dueAt) continue;
    const due = new Date(t.dueAt);
    const dueAt = t.dueAt;
    if (reached(ctx.now, due)) {
      fire(`sla_breached:task:${t.id}:${dueAt}`, (timerKey) =>
        draft.emit('SlaBreached', { target: 'subticket', subticketId: t.id, dueAt }, { timerKey }),
      );
    } else if (reached(ctx.now, addMinutes(due, -ctx.config.dueSoonMinutes[t.priority]))) {
      fire(`sla_due_soon:task:${t.id}:${dueAt}`, (timerKey) =>
        draft.emit('SlaDueSoon', { target: 'subticket', subticketId: t.id, dueAt }, { timerKey }),
      );
    }
  }
};

/**
 * A live child case of a building-emergency incident that is not fixed yet. Its guest updates
 * run here, on the child: Guest Communication owns the guest and records notices on the child.
 */
const isEmergencyChild = (c: Case, config: CoreConfig): boolean =>
  c.parentId !== null &&
  c.parent !== null &&
  c.parent.fixConfirmedAt === null &&
  c.fix.confirmedAt === null &&
  config.buildingEmergency.categories.includes(c.category);

/**
 * HOW_WE_WORK §11: first guest message within 5 min, an update at least every 30 min,
 * no plan in 15 min → call again, no plan in 60 min → the Property Management lead decides.
 *
 * Where the rules live: the 15/60-minute escalations (building side) live on the incident;
 * the 5/30-minute guest updates live on each live child case (one per guest). An incident
 * without live children keeps the guest updates itself.
 */
const buildingEmergency = (draft: Draft, ctx: TickContext, fire: Fire) => {
  const c = draft.state;
  if (isEmergencyChild(c, ctx.config)) {
    guestUpdates(draft, ctx, fire);
    return;
  }
  if (!c.isBuildingEmergency || c.fix.confirmedAt !== null) return;
  if (!hasLiveChildCases(c)) guestUpdates(draft, ctx, fire);
  incidentEscalation(draft, ctx, fire);
};

const guestUpdates = (draft: Draft, ctx: TickContext, fire: Fire) => {
  const c = draft.state;
  const rules = ctx.config.buildingEmergency;
  for (const r of c.affectedReservations) {
    if (r.relation === 'arriving') continue;
    const reservation = ctx.data.reservation(r.reservationId);
    if (reservation && reached(ctx.now, ctx.data.reservationTimes(reservation).checkOutAt))
      continue;
    const last = lastNoticeFor(c, r.reservationId);
    const firstDue = last
      ? addMinutes(new Date(last), rules.guestUpdateEveryMinutes)
      : addMinutes(new Date(c.createdAt), rules.firstGuestMessageMinutes);
    if (!reached(ctx.now, firstDue)) continue;
    // "At least every 30 minutes": while nobody writes, remind again every 30 minutes.
    const slot = Math.floor(minutesBetween(firstDue, ctx.now) / rules.guestUpdateEveryMinutes);
    const due = addMinutes(firstDue, slot * rules.guestUpdateEveryMinutes);
    fire(`guest_update:${r.reservationId}:${last ?? 'first'}:${slot}`, (timerKey) =>
      draft.emit(
        'GuestUpdateDue',
        { reservationId: r.reservationId, dueAt: iso(due), lastNoticeAt: last },
        { timerKey },
      ),
    );
  }
};

const incidentEscalation = (draft: Draft, ctx: TickContext, fire: Fire) => {
  const c = draft.state;
  const rules = ctx.config.buildingEmergency;
  const plan = latestPlan(c);
  const eta =
    plan && (plan.outcome.kind === 'plan' || plan.outcome.kind === 'needs_part')
      ? plan.outcome.eta
      : null;
  const planExpired = plan !== undefined && eta !== null && reached(ctx.now, new Date(eta));
  if (plan && !planExpired) return;
  const clockStart = planExpired && eta ? eta : c.createdAt;
  const waited = minutesBetween(new Date(clockStart), ctx.now);
  const regionTeam = regionTeamOf(c, ctx.data);
  const buildingManagement = c.refs.unitIds[0]
    ? ctx.data.resolveUnit(c.refs.unitIds[0])?.buildingManagement
    : undefined;
  const party = buildingManagement
    ? {
        kind: 'building_management' as const,
        name: [buildingManagement.firstName, buildingManagement.lastName].filter(Boolean).join(' '),
      }
    : undefined;
  const hctx = { ...ctx, clock: { now: () => ctx.now }, jobs: [] };
  if (waited >= rules.callAgainAfterMinutes) {
    fire(`escalation:call_again:${clockStart}`, (timerKey) => {
      draft.emit(
        'EscalationStepReached',
        {
          step: 'call_again',
          ref: null,
          reason: `No plan ${rules.callAgainAfterMinutes} min after ${clockStart}`,
        },
        { timerKey },
      );
      draft.emit(
        'SubticketOpened',
        {
          subticket: buildSubticket(
            {
              kind: 'call_building_management_again',
              owningTeam: 'guest_comm_de_at',
              description:
                'No answer or no plan from the building management: call the emergency line again and log the call.',
              priority: 'urgent',
              ...(party ? { externalParty: party } : {}),
            },
            draft.state,
            hctx,
          ),
        },
        { timerKey: `${timerKey}:task` },
      );
    });
  }
  if (waited >= rules.pmLeadDecidesAfterMinutes) {
    fire(`escalation:pm_lead:${clockStart}`, (timerKey) => {
      draft.emit(
        'EscalationStepReached',
        {
          step: 'pm_lead_decides',
          ref: null,
          reason: `No plan ${rules.pmLeadDecidesAfterMinutes} min after ${clockStart}`,
        },
        { timerKey },
      );
      draft.emit(
        'SubticketOpened',
        {
          subticket: buildSubticket(
            {
              kind: 'pm_lead_decision',
              owningTeam: regionTeam,
              description:
                'No plan within 60 minutes: the Property Management lead decides about spending money or a move.',
              priority: 'urgent',
              needsLead: true,
            },
            draft.state,
            hctx,
          ),
        },
        { timerKey: `${timerKey}:task` },
      );
    });
  }
};

/** Owner silent for 60 min on an urgent heating/water case → the PM lead decides. */
const ownerConsentEscalation = (draft: Draft, ctx: TickContext, fire: Fire) => {
  const c = draft.state;
  const rules = ctx.config.ownerConsent.pmLeadOverride;
  if (!rules.categories.includes(c.category) || !rules.priorities.includes(c.priority)) return;
  const hctx = { ...ctx, clock: { now: () => ctx.now }, jobs: [] };
  for (const consent of c.ownerConsents) {
    if (consent.status !== 'pending') continue;
    if (minutesBetween(new Date(consent.requestedAt), ctx.now) < rules.afterMinutes) continue;
    fire(`consent_escalation:${consent.id}`, (timerKey) => {
      draft.emit(
        'EscalationStepReached',
        {
          step: 'pm_lead_decides',
          ref: consent.id,
          reason: `No written owner consent ${rules.afterMinutes} min after the request`,
        },
        { timerKey },
      );
      draft.emit(
        'SubticketOpened',
        {
          subticket: buildSubticket(
            {
              kind: 'pm_lead_decision',
              owningTeam: regionTeamOf(c, ctx.data),
              description: `Owner has not agreed in writing (${consent.purpose}). PM lead: decide whether to go ahead without the owner (urgent heating/water only).`,
              priority: 'urgent',
              needsLead: true,
              blockedBy: undefined,
            },
            draft.state,
            hctx,
          ),
        },
        { timerKey: `${timerKey}:task` },
      );
    });
  }
};

/** The right approver is off duty: route within limits, or say until when it waits. */
const approverRouting = (draft: Draft, ctx: TickContext, fire: Fire) => {
  for (const action of pendingApprovals(draft.state)) {
    const approver = action.requiredApprover;
    if (approver.kind !== 'team') continue;
    const rule = ctx.config.teams[approver.team];
    if (canTakeWork(rule, ctx.now, draft.state.priority)) continue;
    const route = ctx.config.fallbackRoutes.find(
      (r) => r.fromTeam === approver.team && r.actionTypes.includes(action.type),
    );
    const limit = route ? (compensationLimitOf(route.toTeam, ctx.config) ?? null) : null;
    const availableFrom = nextRegularStart(rule, ctx.now);
    fire(`approver_unavailable:${action.id}`, (timerKey) => {
      if (route && action.amount && limit !== null && action.amount.amount <= limit) {
        draft.emit(
          'ApprovalRerouted',
          {
            actionId: action.id,
            from: approver,
            to: { kind: 'team', team: route.toTeam },
            amount: action.amount,
            reason: `${approver.team} is off duty; ${route.source}`,
          },
          { timerKey },
        );
        return;
      }
      draft.emit(
        'ApproverUnavailable',
        {
          actionId: action.id,
          approver,
          availableFrom: iso(availableFrom),
          fallbackTeam: route?.toTeam ?? null,
          fallbackLimitEur: limit,
        },
        { timerKey },
      );
      if (route) {
        const tz = rule.timeZone;
        const when = `${toLocal(availableFrom, tz).date} ${toLocal(availableFrom, tz).time}`;
        draft.emit(
          'SubticketOpened',
          {
            subticket: buildSubticket(
              {
                kind: 'decide_compensation',
                owningTeam: route.toTeam,
                description: `${approver.team} is off duty until ${when}. You may offer up to ${limit ?? 0} EUR now within your own limit; anything above waits for ${approver.team}.`,
                priority: draft.state.priority,
              },
              draft.state,
              { ...ctx, clock: { now: () => ctx.now }, jobs: [] },
            ),
          },
          { timerKey: `${timerKey}:task` },
        );
      }
    });
  }
};

/**
 * A task's team is off duty and the task cannot wait: request a handover to the fallback team.
 * Like every handover it stays pending until the fallback team accepts it.
 */
const taskRouting = (draft: Draft, ctx: TickContext, fire: Fire) => {
  for (const task of draft.state.subtickets) {
    if (!isOpenSubticket(task) || !task.dueAt || task.pendingHandover) continue;
    const rule = ctx.config.teams[task.owningTeam];
    if (canTakeWork(rule, ctx.now, task.priority)) continue;
    const nextAt = nextRegularStart(rule, ctx.now);
    if (new Date(task.dueAt).getTime() >= nextAt.getTime()) continue;
    const route = ctx.config.fallbackRoutes.find(
      (r) => r.fromTeam === task.owningTeam && r.taskKinds.includes(task.kind),
    );
    if (!route || !canTakeWork(ctx.config.teams[route.toTeam], ctx.now, task.priority)) continue;
    const fromTeam = task.owningTeam;
    fire(`task_route:${task.id}`, (timerKey) => {
      requestHandover(draft, ctx, {
        ticketId: task.id,
        toTeam: route.toTeam,
        toAssignee: null,
        reason: `${fromTeam} is off duty; ${route.source}`,
        actor: SYSTEM_ACTOR,
        timerKey,
      });
    });
  }
};

/** Whom an unaccepted handover goes to: a lead of the receiving team (on duty first), else the team. */
const handoverEscalationTarget = (
  h: PendingHandover,
  ticketId: string,
  ctx: TickContext,
): NextActor => {
  const leads = ctx.config.staff.filter((s) => s.team === h.toTeam && s.roles.includes('lead'));
  const lead = leads.find((s) => isOnDuty(s, ctx.now)) ?? leads[0];
  const reason = `Handover from ${h.fromTeam} not accepted within ${ctx.config.handover.acceptWithinMinutes} min: accept it or assign someone in ${h.toTeam}`;
  return lead
    ? { kind: 'person', id: lead.staffId, team: h.toTeam, reason, dueAt: iso(ctx.now), ticketId }
    : { kind: 'team', id: h.toTeam, team: h.toTeam, reason, dueAt: iso(ctx.now), ticketId };
};

/** A handover is pending until accepted; after N minutes (config) it is escalated once. */
const handoverEscalation = (draft: Draft, ctx: TickContext, fire: Fire) => {
  for (const t of ownedTickets(draft.state)) {
    const h = t.pendingHandover;
    if (!h || h.escalatedAt !== null) continue;
    const waited = minutesBetween(new Date(h.requestedAt), ctx.now);
    if (waited < ctx.config.handover.acceptWithinMinutes) continue;
    fire(`handover_escalated:${h.id}`, (timerKey) =>
      draft.emit(
        'HandoverEscalated',
        {
          ticketId: t.id,
          handoverId: h.id,
          waitedMinutes: waited,
          escalatedTo: handoverEscalationTarget(h, t.id, ctx),
        },
        { timerKey },
      ),
    );
  }
};

/**
 * Shift end (people.json via config.staff): an assignee who goes off duty within
 * config.shift.promptMinutesBefore is asked to hand over, once per ticket and shift end.
 * HOW_WE_WORK §11.6 "At the end of the night shift the case is … handed over".
 */
const shiftEnd = (draft: Draft, ctx: TickContext, fire: Fire) => {
  for (const t of ownedTickets(draft.state)) {
    const assignee = t.assignee;
    if (!assignee || t.pendingHandover) continue;
    const member = ctx.config.staff.find((s) => s.staffId === assignee);
    if (!member) continue;
    const end = shiftEndToPrompt(member, ctx.now, ctx.config.shift.promptMinutesBefore);
    if (!end) continue;
    const offDutyAt = iso(end);
    fire(`shift_end:${t.id}:${assignee}:${offDutyAt}`, (timerKey) =>
      draft.emit('ShiftEndPrompted', { ticketId: t.id, assignee, offDutyAt }, { timerKey }),
    );
  }
};
