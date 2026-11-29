import type { CoreConfig } from '../config/index.js';
import type { Case } from '../domain/case.js';
import type { Category } from '../domain/enums.js';
import { isTerminal } from '../domain/status.js';

/**
 * Which tickets count as "repairs" for building-aware priority (docs/specs/STATUS-lane-B.md):
 * an open, unit-scope `case` about a problem with the flat itself, that is at least "major".
 * Building incidents (scope building/property), reservation-scope cases (stay changes, double
 * bookings, compensation …) and internal planning tickets from detectors are not repairs.
 */
/**
 * Not `access`: a guest who cannot get in cannot wait in the flat for a move tomorrow
 * (HOW_WE_WORK §6), so a lockout is never lowered by building-aware priority.
 */
export const REPAIR_CATEGORIES: readonly Category[] = [
  'heating_hot_water',
  'water',
  'power',
  'safety',
  'pests',
  'cleaning',
  'equipment',
  'internet',
  'mould_damp',
];

/** Detector tickets that are planning work, not a broken flat: a move never helps there. */
export const NON_REPAIR_DETECTORS: readonly string[] = [
  'cleaning_conflict',
  'cleaner_day_off',
  'lock_battery_low',
  'double_booking',
  'building_incident',
  /** Guest requests from the app catalog (agent/intents.ts GUEST_REQUEST_DETECTOR). */
  'guest_request',
];

export type Severity = 'minor' | 'major' | 'severe';

/** The extraction's impact severity when it gave one, else the category default from config. */
export const severityOf = (
  ticket: Pick<Case, 'category' | 'facts'>,
  config: CoreConfig,
): { readonly severity: Severity; readonly from: 'impact' | 'category' } => {
  const impact = ticket.facts?.impact?.severity;
  return impact
    ? { severity: impact, from: 'impact' }
    : { severity: config.priority.severityByCategory[ticket.category], from: 'category' };
};

export type RepairCheck =
  | { readonly repair: true; readonly unitId: string; readonly severity: Severity }
  | { readonly repair: false; readonly why: string };

export const checkRepair = (ticket: Case, config: CoreConfig): RepairCheck => {
  const unitId = ticket.refs.unitIds[0];
  if (isTerminal(ticket.status)) return { repair: false, why: `the ticket is ${ticket.status}` };
  if (ticket.ticketKind !== 'case' || ticket.scope !== 'unit') {
    return { repair: false, why: `scope ${ticket.scope} is not one flat` };
  }
  if (!unitId) return { repair: false, why: 'the ticket names no flat' };
  if (!REPAIR_CATEGORIES.includes(ticket.category)) {
    return { repair: false, why: `${ticket.category} is not a problem with the flat` };
  }
  if (ticket.origin.detector && NON_REPAIR_DETECTORS.includes(ticket.origin.detector)) {
    return { repair: false, why: `planning ticket from ${ticket.origin.detector}` };
  }
  const { severity } = severityOf(ticket, config);
  if (severity === 'minor') return { repair: false, why: 'minor problem' };
  return { repair: true, unitId, severity };
};

export const isRepair = (ticket: Case, config: CoreConfig): boolean =>
  checkRepair(ticket, config).repair;
