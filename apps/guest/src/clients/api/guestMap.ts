import { type GuestView, type IntentKind, TEMPLATES } from '@arbio-station/tickets';
import type { GuestStage } from '../../domain/stage';
import type { GuestAction, GuestCaseView, GuestQuestion, NewCaseInput } from '../types';

/** GuestView does not carry a ticket id yet (NEEDS-API); use it when present, else a stable local id. */
export const caseIdOf = (v: GuestView, i: number): string => {
  const id = (v as { ticketId?: unknown }).ticketId;
  return typeof id === 'string' && id !== '' ? id : `gv-${i}`;
};
/** Only real ticket ids are sent with intents. */
export const ticketIdForIntent = (caseId: string): string | undefined => (caseId.startsWith('gv-') ? undefined : caseId);

export function stageOf(v: GuestView): GuestStage {
  switch (v.status) {
    case 'received': return 'reported';
    case 'working_on_it': return 'in_progress';
    case 'waiting_for_partner': return v.timeWindow ? 'scheduled' : 'in_progress';
    case 'waiting_for_you': return 'waiting_on_you';
    case 'fixed_please_confirm': return 'fixed_pending_confirmation';
    case 'resolved': case 'closed': return 'resolved';
  }
}

const isMove = (v: GuestView) => v.headline === TEMPLATES.en.bookingChange || v.headline === TEMPLATES.de.bookingChange;

/** The lime question the guest should answer, derived from the guest-facing status. */
export function questionOf(v: GuestView, caseId: string): GuestQuestion | null {
  if (v.status === 'fixed_please_confirm') {
    return {
      id: `${caseId}:confirm_fixed:${v.updatedAt}`, kind: 'confirm_fixed', prompt: v.headline, detail: v.nextStep, proposed: false,
      options: [
        { id: 'fixed', label: 'Yes, it works', primary: true, kind: 'accept' },
        { id: 'still_broken', label: 'No, still broken', kind: 'decline' },
      ],
    };
  }
  if (v.status === 'waiting_for_you' && isMove(v)) {
    return {
      id: `${caseId}:accept_move:${v.updatedAt}`, kind: 'accept_move', prompt: v.headline, detail: v.nextStep, proposed: true,
      options: [
        { id: 'confirm_move', label: 'Yes, that works', primary: true, kind: 'accept' },
        { id: 'decline_move', label: 'No, it does not', kind: 'decline' },
      ],
    };
  }
  return null;
}

/** GET /guest/status item → the guest app's case view (headline → title, status → stage, nextStep/timeWindow → nextMoment). */
export function toGuestCaseView(v: GuestView, i: number, reservationId: string): GuestCaseView {
  const id = caseIdOf(v, i);
  const stage = stageOf(v);
  const nextText = [v.nextStep, v.timeWindow?.text].filter(Boolean).join(' ');
  return {
    id, reservationId, title: v.headline, category: 'other', stage, ownerLabel: 'Arbio guest team',
    nextMoment: stage === 'resolved' || nextText === '' ? null : { text: nextText, ...(v.timeWindow ? { at: v.timeWindow.until } : {}) },
    createdAt: v.updatedAt, updatedAt: v.updatedAt,
    updates: [{ at: v.updatedAt, text: [v.headline, v.nextStep].filter(Boolean).join(' ') }, ...v.tips.map(tip => ({ at: v.updatedAt, text: tip }))],
    photos: [], question: questionOf(v, id), urgent: v.status === 'waiting_for_you',
  };
}

export type IntentBody = { kind: IntentKind; ticketId?: string; details?: { text?: string } };

/** A guest's answer to a derived question → the intent the API expects. */
export function answerToIntent(caseId: string, q: GuestQuestion, action: GuestAction): IntentBody {
  const ticketId = ticketIdForIntent(caseId);
  const opt = q.options.find(o => o.id === action.optionId);
  const yes = opt?.kind === 'accept';
  const kind: IntentKind = q.kind === 'accept_move'
    ? (yes ? 'guest_confirms_move' : 'guest_declines_move')
    : (yes ? 'guest_reports_fixed' : 'guest_reports_still_broken'); // anything but an explicit yes fails toward "still broken"
  const text = action.note?.trim();
  return { kind, ...(ticketId ? { ticketId } : {}), ...(text ? { details: { text: text.slice(0, 1000) } } : {}) };
}

export function reopenToIntent(caseId: string, note: string): IntentBody {
  const ticketId = ticketIdForIntent(caseId);
  const text = note.trim();
  return { kind: 'guest_reports_still_broken', ...(ticketId ? { ticketId } : {}), ...(text ? { details: { text: text.slice(0, 1000) } } : {}) };
}

/** New issue → guest_reports_problem with the guest's words (category and urgency go in the text; the core triages). */
export function newCaseToIntent(input: NewCaseInput): IntentBody {
  const text = `${input.description.trim()} [category: ${input.category}; urgency: ${input.urgency}]`.slice(0, 1000);
  return { kind: 'guest_reports_problem', details: { text } };
}

/** Request kind → intent, for the requests that have one. */
export const REQUEST_INTENT: Partial<Record<string, IntentKind>> = {
  late_checkout: 'guest_requests_late_checkout', early_checkin: 'guest_requests_early_checkin', extend: 'guest_requests_extension',
};

/** Client idempotency key matching the API's /^[A-Za-z0-9_-]{8,64}$/. */
export const newIntentId = (): string =>
  `web-${(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64);
