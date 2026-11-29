import type { CompensationStep } from '../config/actions.js';
import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Action, Case } from '../domain/case.js';
import type { ActionParams, Actor, Approver, StaffActor } from '../domain/common.js';
import type { ActionType, TeamId, Tier } from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import { assessArrivalReadiness, assessLateCheckout } from '../jobs/cleaning-rules.js';
import type { Job } from '../jobs/job.js';
import { err, ok, type Result } from '../shared/result.js';
import { fromLocal, toLocal } from '../shared/time.js';
import { ownerBudgetEur, regionTeamOf } from './queries.js';

export interface ResolvedActionPolicy {
  readonly tier: Tier;
  readonly requiredApprover: Approver;
  readonly needsOwnerConsent: boolean;
  readonly rule: string;
  readonly notes: readonly string[];
}

const ladderStepFor = (amount: number, ladder: readonly CompensationStep[]): CompensationStep => {
  for (const step of ladder) if (step.upToEur === null || amount <= step.upToEur) return step;
  const last = ladder.at(-1);
  if (!last) throw new Error('Compensation ladder is empty');
  return last;
};

const approverOfStep = (step: CompensationStep): Approver =>
  step.approver === 'finops_and_senior'
    ? { kind: 'finops_and_senior' }
    : { kind: 'team', team: step.approver };

/** Who may approve this amount (HOW_WE_WORK rules: limits → Guest Experience → senior + FinOps). */
export const approverForAmount = (amount: number, config: CoreConfig): Approver =>
  approverOfStep(ladderStepFor(amount, config.compensationLadder));

/** The most a team may approve on its own, or undefined if it is not on the ladder. */
export const compensationLimitOf = (team: TeamId, config: CoreConfig): number | undefined => {
  const step = config.compensationLadder.find((s) => s.approver === team);
  return step?.upToEur ?? undefined;
};

/**
 * Policy for a proposed action, from config. Tier and approver are never taken from the
 * caller: they come from the action type, the amount, the case and who is on duty now.
 */
export const resolveActionPolicy = (input: {
  readonly type: ActionType;
  readonly amountEur: number | null;
  readonly params: ActionParams;
  readonly state: Case;
  readonly now: Date;
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly config: CoreConfig;
}): Result<ResolvedActionPolicy, DomainError> => {
  const { type, amountEur, params, state, now, data, jobs, config } = input;
  const rule = config.actions[type];
  if (rule.needsAmount && amountEur === null) {
    return err(domainError('AMOUNT_REQUIRED', `${type} needs an amount (EUR) to check the policy`));
  }
  const notes: string[] = [rule.why];
  const regionTeam = regionTeamOf(state, data);

  let requiredApprover: Approver;
  switch (rule.approver.kind) {
    case 'none':
      requiredApprover = { kind: 'none' };
      break;
    case 'team':
      requiredApprover = { kind: 'team', team: rule.approver.team };
      break;
    case 'region_pm':
      requiredApprover = { kind: 'team', team: regionTeam };
      break;
    case 'region_pm_lead':
      requiredApprover = { kind: 'team_lead', team: regionTeam };
      break;
    case 'compensation_ladder':
      requiredApprover = approverForAmount(amountEur ?? 0, config);
      break;
    case 'on_duty_guest_experience_else_pm_lead': {
      const gxOnDuty = data.isTeamAvailable('guest_experience', now);
      requiredApprover = gxOnDuty
        ? { kind: 'team', team: 'guest_experience' }
        : { kind: 'team_lead', team: regionTeam };
      notes.push(
        gxOnDuty
          ? 'Guest Experience is on duty and decides.'
          : 'Guest Experience is off duty: the Property Management lead on duty decides.',
      );
      break;
    }
  }

  let tier: Tier = rule.tier;
  if (type === 'approve_late_checkout') {
    const reservationId = typeof params.reservationId === 'string' ? params.reservationId : null;
    const time = typeof params.newCheckOutTime === 'string' ? params.newCheckOutTime : null;
    const reservation = reservationId ? data.reservation(reservationId) : undefined;
    if (!reservation || !time) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          'approve_late_checkout needs params.reservationId and params.newCheckOutTime',
        ),
      );
    }
    const assessment = assessLateCheckout({
      reservation,
      requestedCheckOutTime: time,
      data,
      jobs,
      changes: state.reservationChanges,
      config,
    });
    notes.push(assessment.explanation);
    if (!assessment.fits) {
      tier = 'human_only';
      notes.push(
        `Suggested instead: check-out at ${assessment.latestFittingCheckOutTime} (one tap, adds no delay).`,
      );
    }
  }
  if (type === 'approve_early_checkin') {
    const reservationId = typeof params.reservationId === 'string' ? params.reservationId : null;
    const time = typeof params.newCheckInTime === 'string' ? params.newCheckInTime : null;
    const reservation = reservationId ? data.reservation(reservationId) : undefined;
    if (!reservation || !time) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          'approve_early_checkin needs params.reservationId and params.newCheckInTime',
        ),
      );
    }
    const readiness = assessArrivalReadiness({
      arriving: reservation,
      data,
      jobs,
      changes: state.reservationChanges,
      config,
    });
    const tz = data.resolveUnit(reservation.unitResourceId)?.timeZone ?? 'Europe/Berlin';
    if (readiness.readyAt && toLocal(readiness.readyAt, tz).time > time) {
      tier = 'human_only';
      notes.push(
        `Not ready at ${time}: the flat is ready at about ${toLocal(readiness.readyAt, tz).time}.`,
      );
    }
  }

  if (type === 'extend_stay') {
    // HOW_WE_WORK §3: only a free flat is extended without a person (also after a promotion).
    const reservationId = typeof params.reservationId === 'string' ? params.reservationId : null;
    const date = typeof params.newDepartureDate === 'string' ? params.newDepartureDate : null;
    const reservation = reservationId ? data.reservation(reservationId) : undefined;
    if (reservation && date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const tz = data.resolveUnit(reservation.unitResourceId)?.timeZone ?? 'Europe/Berlin';
      const from = data.reservationTimes(reservation).checkOutAt;
      const until = fromLocal(date, reservation.checkOutTime, tz);
      const busy = data
        .reservationsOverlapping(reservation.unitResourceId, from, until)
        .some((r) => r.resourceId !== reservation.resourceId);
      if (busy) {
        tier = 'human_only';
        notes.push(`The flat is booked before ${date}: a person decides.`);
      }
    }
  }

  let needsOwnerConsent = rule.ownerConsent === 'always';
  if (rule.ownerConsent === 'over_budget' && amountEur !== null) {
    const budget = ownerBudgetEur(state, data, config);
    if (amountEur > budget) {
      if (config.ownerConsent.neverBlockCategories.includes(state.category)) {
        notes.push(
          `Over the owner's budget (${budget} EUR) but a safety/access fix is never blocked waiting for consent; inform the owner afterwards.`,
        );
      } else {
        needsOwnerConsent = true;
        notes.push(`Over the owner's budget of ${budget} EUR: written owner consent needed first.`);
      }
    }
  }
  return ok({
    tier,
    requiredApprover,
    needsOwnerConsent,
    rule: `${type}:${tier}`,
    notes,
  });
};

export type ApprovalCoverage = 'full' | 'finops' | 'senior' | 'none';

/** What part of the required approval this staff member can give. */
export const approvalCoverage = (actor: StaffActor, approver: Approver): ApprovalCoverage => {
  switch (approver.kind) {
    case 'none':
      return 'full';
    case 'team':
      if (actor.team === approver.team) return 'full';
      // Guest Experience may decide anything Guest Communication may decide.
      if (approver.team === 'guest_comm_de_at' && actor.team === 'guest_experience') return 'full';
      return 'none';
    case 'team_lead':
      return actor.team === approver.team && actor.roles.includes('lead') ? 'full' : 'none';
    case 'finops_and_senior':
      if (actor.team === 'finops') return 'finops';
      if (actor.roles.includes('senior')) return 'senior';
      return 'none';
  }
};

/** Both halves present, given by two different people. */
export const finopsAndSeniorComplete = (action: Action): boolean => {
  const finops = action.approvals.filter((a) => a.covers === 'finops').map((a) => a.actorId);
  const senior = action.approvals.filter((a) => a.covers === 'senior').map((a) => a.actorId);
  return finops.some((f) => senior.some((s) => s !== f));
};

export const isStaff = (actor: Actor): actor is StaffActor => actor.source === 'staff';

export const isAutomation = (actor: Actor): boolean =>
  actor.source === 'bot' || actor.source === 'system';
