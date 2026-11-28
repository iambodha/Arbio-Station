import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Action, Case, ExternalReport, OwnerConsent, Subticket } from '../domain/case.js';
import {
  type CaseStatus,
  type Category,
  type GuestFacingStatus,
  OPEN_SUBTICKET_STATUSES,
  PRIORITY_RANK,
  type Priority,
  type TeamId,
  type WaitingOn,
} from '../domain/enums.js';

/** Small read helpers over a Case. Pure. */

export const openSubtickets = (c: Case): readonly Subticket[] =>
  c.subtickets.filter((t) => OPEN_SUBTICKET_STATUSES.includes(t.status));

export const findSubticket = (c: Case, taskId: string): Subticket | undefined =>
  c.subtickets.find((t) => t.id === taskId);

export const findAction = (c: Case, actionId: string): Action | undefined =>
  c.actions.find((a) => a.id === actionId);

export const findConsent = (c: Case, consentId: string): OwnerConsent | undefined =>
  c.ownerConsents.find((x) => x.id === consentId);

export const consentForAction = (c: Case, action: Action): OwnerConsent | undefined =>
  [...c.ownerConsents].reverse().find((x) => x.actionId === action.id);

export const isConsentSatisfied = (c: Case, action: Action): boolean => {
  if (!action.needsOwnerConsent) return true;
  const consent = consentForAction(c, action);
  return consent?.status === 'granted' || consent?.status === 'overridden';
};

/** Proposed actions that a person still has to approve. */
export const pendingApprovals = (c: Case): readonly Action[] =>
  c.actions.filter((a) => a.state === 'proposed' && a.tier !== 'safe_auto');

/** Approved actions that cannot run until the owner agrees in writing. */
export const consentBlockedActions = (c: Case): readonly Action[] =>
  c.actions.filter((a) => a.state === 'approved' && !isConsentSatisfied(c, a));

export const lastNoticeFor = (c: Case, reservationId: string): string | null => {
  const notices = c.guestNotices.filter((n) => n.reservationId === reservationId);
  return notices.at(-1)?.at ?? null;
};

/** The latest external report that gave a plan or a fix (HOW_WE_WORK §11.5 "a plan"). */
export const latestPlan = (c: Case): ExternalReport | undefined =>
  [...c.externalReports]
    .reverse()
    .find((r) => ['plan', 'needs_part', 'fixed'].includes(r.outcome.kind));

export const isWaitingExternally = (c: Case): boolean =>
  c.fix.reportedAt === null &&
  (c.waitingReason === 'building_management' ||
    c.waitingReason === 'technician_visit' ||
    c.waitingReason === 'spare_part');

export const deriveWaitingOn = (c: Case): WaitingOn => {
  switch (c.status) {
    case 'closed':
    case 'cancelled':
    case 'merged':
      return 'none';
    case 'waiting_on_guest':
      return 'guest';
    case 'waiting_on_external':
      return 'external_party';
    case 'awaiting_approval':
      return pendingApprovals(c).length === 0 && consentBlockedActions(c).length > 0
        ? 'owner_consent'
        : 'approval';
    default:
      return 'team';
  }
};

const GUEST_FACING: Readonly<Record<CaseStatus, GuestFacingStatus>> = {
  open: 'received',
  in_progress: 'working_on_it',
  awaiting_approval: 'working_on_it',
  waiting_on_guest: 'waiting_for_you',
  waiting_on_external: 'waiting_for_partner',
  fix_reported: 'fixed_please_confirm',
  resolved_pending_guest_notice: 'resolved',
  closed: 'closed',
  cancelled: 'closed',
  merged: 'working_on_it',
};

export const deriveGuestFacingStatus = (c: Case): GuestFacingStatus => GUEST_FACING[c.status];

/** The extraction's priority never goes below the safety floors in config. */
export const applyPriorityFloors = (
  suggested: Priority,
  category: Category,
  vulnerableGuests: boolean,
  config: CoreConfig,
): Priority => {
  let result = suggested;
  for (const floor of config.priorityFloors) {
    if (floor.category !== category) continue;
    if (floor.onlyWhenVulnerableGuests && !vulnerableGuests) continue;
    if (PRIORITY_RANK[floor.minimum] > PRIORITY_RANK[result]) result = floor.minimum;
  }
  return result;
};

export const higherPriority = (a: Priority, b: Priority): Priority =>
  PRIORITY_RANK[a] >= PRIORITY_RANK[b] ? a : b;

/** Property Management team for the case's city (Berlin → _de, Vienna → _at). */
export const regionTeamOf = (c: Case, data: ArbioDataSource): TeamId => {
  const unitId = c.refs.unitIds[0];
  return (
    (unitId ? data.resolveUnit(unitId)?.region.propertyManagementTeam : undefined) ??
    'property_management_de'
  );
};

export const propertyIdOf = (c: Case, data: ArbioDataSource): string | null => {
  if (c.refs.propertyId) return c.refs.propertyId;
  const unitId = c.refs.unitIds[0];
  return unitId ? (data.propertyIdOf(unitId) ?? null) : null;
};

export const ownerBudgetEur = (c: Case, data: ArbioDataSource, config: CoreConfig): number => {
  const propertyId = propertyIdOf(c, data);
  return (
    (propertyId ? config.ownerConsent.budgetByPropertyId[propertyId] : undefined) ??
    config.ownerConsent.defaultBudgetEur
  );
};

/**
 * First-response SLA is met once the case left "open" and, for guest-reported cases,
 * the guest has had an answer.
 */
export const firstResponseMet = (c: Case): boolean =>
  c.status !== 'open' && (c.origin.kind !== 'guest_case' || c.guestNotices.length > 0);
