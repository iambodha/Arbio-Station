import type {
  GuestNotification,
  GuestRequest,
  GuestRequestKind,
  GuestTicket,
  GuestTicketDetail,
} from '@arbio-station/api-client/contracts';
import {
  type Case,
  type CaseEvent,
  evolve,
  type GuestLanguage,
  guestQuestionOf,
  type PmsAdapter,
  type StationEvent,
  toGuestView,
} from '@arbio-station/tickets';

/**
 * What a guest sees of their tickets: the core's guest view (templates only) plus the real
 * ticket id, a question when the guest must answer, and a guest-visible history. Nothing of a
 * case's free text (notes, facts, staff or owner names) reaches these shapes.
 */

const incidentOf = (c: Case, byId: ReadonlyMap<string, Case>) =>
  c.parentId ? (byId.get(c.parentId) ?? null) : null;

export const guestTicketOf = (
  c: Case,
  reservationId: string,
  data: PmsAdapter,
  byId: ReadonlyMap<string, Case>,
): GuestTicket | null => {
  const view = toGuestView(c, reservationId, { data, incident: incidentOf(c, byId) });
  if (!view) return null;
  const question = guestQuestionOf(c, reservationId, view.language);
  return {
    ticketId: c.id,
    category: c.category,
    status: view.status,
    headline: view.headline,
    nextStep: view.nextStep === '' ? null : view.nextStep,
    timeWindow: view.timeWindow,
    tips: view.tips,
    question: question
      ? { kind: question.kind, text: question.text, answers: question.answers }
      : null,
    language: view.language,
    createdAt: new Date(c.createdAt).toISOString(),
    updatedAt: new Date(view.updatedAt).toISOString(),
  };
};

export const guestTicketsOf = (
  tickets: readonly Case[],
  reservationId: string,
  data: PmsAdapter,
): GuestTicket[] => {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  return tickets
    .filter((c) => c.affectedReservations.some((r) => r.reservationId === reservationId))
    .flatMap((c) => guestTicketOf(c, reservationId, data, byId) ?? [])
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};

const NOTICE_TEXT: Readonly<Record<GuestLanguage, Readonly<Record<string, string>>>> = {
  en: {
    first_response: 'We received your message.',
    update: 'There is an update on your request.',
    warning: 'Please note an important change for your stay.',
    offer: 'We have an offer for you.',
    question: 'We have a question for you.',
    resolution: 'Your request is resolved.',
  },
  de: {
    first_response: 'Wir haben Ihre Nachricht erhalten.',
    update: 'Es gibt Neuigkeiten zu Ihrer Anfrage.',
    warning: 'Bitte beachten Sie eine wichtige Änderung für Ihren Aufenthalt.',
    offer: 'Wir haben ein Angebot für Sie.',
    question: 'Wir haben eine Frage an Sie.',
    resolution: 'Ihre Anfrage ist erledigt.',
  },
};

/**
 * Walks a ticket's events once: every guest-facing status change (history) and every notice
 * to this guest (GuestNotified), each with the template text of that moment.
 */
export const guestTimelineOf = (
  events: readonly CaseEvent[],
  reservationId: string,
  data: PmsAdapter,
  incident: Case | null,
): {
  readonly history: GuestTicketDetail['history'];
  readonly notices: Omit<GuestNotification, 'read'>[];
} => {
  const history: { at: string; status: GuestTicketDetail['status']; text: string }[] = [];
  const notices: Omit<GuestNotification, 'read'>[] = [];
  let state: Case | null = null;
  let last: string | null = null;
  for (const e of events) {
    state = evolve(state, e);
    const view = toGuestView(state, reservationId, { data, incident });
    if (!view) continue;
    if (view.status !== last) {
      last = view.status;
      history.push({
        at: new Date(e.occurredAt).toISOString(),
        status: view.status,
        text: view.headline,
      });
    }
    if (e.type === 'GuestNotified' && e.payload.notice.reservationId === reservationId) {
      const kind = e.payload.notice.kind;
      const t = NOTICE_TEXT[view.language];
      notices.push({
        id: `${e.caseId}:${e.seq}`,
        at: new Date(e.occurredAt).toISOString(),
        ticketId: e.caseId,
        kind,
        text: `${t[kind] ?? ''} ${view.headline}`.trim(),
      });
    }
  }
  return { history, notices };
};

const REQUEST_ACTION: Readonly<Record<GuestRequestKind, string>> = {
  guest_requests_late_checkout: 'approve_late_checkout',
  guest_requests_early_checkin: 'approve_early_checkin',
  guest_requests_extension: 'extend_stay',
};

export const isRequestKind = (kind: string): kind is GuestRequestKind => kind in REQUEST_ACTION;

/** GET /guest/requests: what the guest asked for (station stream) and where it stands. */
export const guestRequestsOf = (
  station: readonly StationEvent[],
  tickets: readonly Case[],
  reservationId: string,
): GuestRequest[] => {
  const out: GuestRequest[] = [];
  for (const e of station) {
    if (e.type !== 'GuestIntentReceived' || e.payload.reservationId !== reservationId) continue;
    const kind = e.payload.kind;
    if (!isRequestKind(kind)) continue;
    const ticket = e.payload.ticketId
      ? tickets.find((t) => t.id === e.payload.ticketId)
      : undefined;
    const actions = (ticket?.actions ?? []).filter(
      (a) =>
        a.type === REQUEST_ACTION[kind] &&
        (a.params.reservationId === undefined || a.params.reservationId === reservationId),
    );
    const latest = actions.at(-1);
    const status: GuestRequest['status'] =
      latest?.state === 'approved' || latest?.state === 'executed'
        ? 'approved'
        : latest?.state === 'rejected'
          ? 'declined'
          : 'received';
    out.push({
      requestId: e.payload.intentId,
      kind,
      ticketId: e.payload.ticketId,
      status,
      details: e.payload.details ?? {},
      createdAt: new Date(e.occurredAt).toISOString(),
      updatedAt: new Date(
        latest?.executedAt ?? latest?.decidedAt ?? ticket?.updatedAt ?? e.occurredAt,
      ).toISOString(),
    });
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
};
