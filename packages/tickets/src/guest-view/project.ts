import type { ArbioDataSource } from '../data/source.js';
import type { AffectedReservation, Case } from '../domain/case.js';
import type { GuestFacingStatus } from '../domain/enums.js';
import { type TimeZone, toLocal } from '../shared/time.js';
import {
  fill,
  type GuestLanguage,
  type GuestTemplates,
  languageFor,
  TEMPLATES,
} from './templates.js';
import { GUEST_TIPS } from './tips.js';

export interface GuestView {
  readonly reservationId: string;
  readonly language: GuestLanguage;
  readonly status: GuestFacingStatus;
  readonly headline: string;
  readonly nextStep: string;
  readonly timeWindow: { readonly until: string; readonly text: string } | null;
  readonly tips: readonly string[];
  readonly updatedAt: string;
}

const formatWhen = (
  at: Date,
  precision: 'time' | 'day',
  tz: TimeZone,
  t: GuestTemplates,
): string => {
  const local = toLocal(at, tz);
  const [, month, day] = local.date.split('-').map(Number);
  const weekday = t.weekdays[local.weekday - 1] ?? '';
  const monthName = t.months[(month ?? 1) - 1] ?? '';
  const date =
    t === TEMPLATES.de ? `${weekday}, ${day}. ${monthName}` : `${weekday} ${day} ${monthName}`;
  return precision === 'day' ? date : `${date} ${t.at} ${local.time}`;
};

const lines = (
  c: Case,
  me: AffectedReservation,
  t: GuestTemplates,
  when: string | null,
): { headline: string; nextStep: string } => {
  const topic = t.topic[c.category];
  const v = { topic, when: when ?? '' };
  const resolved = c.status === 'resolved_pending_guest_notice' || c.status === 'closed';
  if (c.status === 'cancelled') return { headline: t.closed, nextStep: '' };
  if (resolved) return { headline: fill(t.resolved, v), nextStep: t.resolvedNext };
  if (c.status === 'fix_reported')
    return { headline: fill(t.fixedConfirm, v), nextStep: t.fixedConfirmNext };
  if (c.category === 'double_booking') {
    return {
      headline: t.bookingChange,
      nextStep: c.status === 'waiting_on_guest' ? t.bookingChangeNext : t.workingNext,
    };
  }
  if (c.waitingReason === 'cleaning' && when)
    return { headline: fill(t.readyAt, v), nextStep: t.readyNext };
  if (me.relation === 'arriving' && c.scope === 'building') {
    return {
      headline: fill(t.arrivingBuilding, v),
      nextStep: when ? `${fill(t.expectedBack, v)} ${t.arrivingNext}` : t.arrivingNext,
    };
  }
  if (c.status === 'waiting_on_guest')
    return { headline: fill(t.needAnswer, v), nextStep: t.needAnswerNext };
  if (c.waitingReason === 'building_management') {
    return {
      headline: fill(t.buildingWorking, v),
      nextStep: when ? fill(t.expectedBack, v) : t.noEtaYet,
    };
  }
  if (c.waitingReason === 'spare_part') {
    return {
      headline: fill(t.sparePart, v),
      nextStep: when ? fill(t.partExpected, v) : t.partNoDate,
    };
  }
  if (c.waitingReason === 'technician_visit') {
    return {
      headline: fill(t.technicianBooked, v),
      nextStep: when ? fill(t.technicianAt, v) : t.workingNext,
    };
  }
  if (c.status === 'open') {
    return {
      headline: fill(t.received, v),
      nextStep: c.isBuildingEmergency ? t.emergencyNext : t.workingNext,
    };
  }
  return {
    headline: fill(t.working, v),
    nextStep: c.isBuildingEmergency ? t.emergencyNext : t.workingNext,
  };
};

/**
 * What one guest sees about one case: plain-language status, next step, an honest time window.
 * Pass the incident for a merged child case: the guest then sees the incident, but only
 * what applies to them (in the flat vs arriving). Returns null when the guest should see
 * nothing (not their case, or Guest Communication has not told them yet).
 */
export const toGuestView = (
  c: Case,
  reservationId: string,
  ctx: { readonly data: ArbioDataSource; readonly incident?: Case | null },
): GuestView | null => {
  const source =
    c.status === 'merged' && ctx.incident && ctx.incident.id === c.parentIncidentId
      ? ctx.incident
      : c;
  const me =
    source.affectedReservations.find((r) => r.reservationId === reservationId) ??
    c.affectedReservations.find((r) => r.reservationId === reservationId);
  if (!me) return null;
  if (
    source.guestVisibility === 'after_notice' &&
    !source.guestNotices.some((n) => n.reservationId === reservationId)
  ) {
    return null;
  }
  const language = languageFor(me.language);
  const t = TEMPLATES[language];
  const unit = ctx.data.resolveUnit(me.unitId);
  const tz = unit?.timeZone ?? 'Europe/Berlin';
  const eta = source.expectedResolutionAt ? new Date(source.expectedResolutionAt) : null;
  const when = eta ? formatWhen(eta, source.expectedResolutionPrecision, tz, t) : null;
  const { headline, nextStep } = lines(source, me, t, when);
  const tips = GUEST_TIPS.filter((tip) => tip.applies({ case: source, me, unit })).map(
    (tip) => tip.text[language],
  );
  return {
    reservationId,
    language,
    status: source.guestFacingStatus,
    headline,
    nextStep,
    timeWindow: eta && when ? { until: eta.toISOString(), text: when } : null,
    tips,
    updatedAt: source.updatedAt,
  };
};
