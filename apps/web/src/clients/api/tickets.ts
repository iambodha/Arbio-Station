import { createGuestClient, type GuestClient } from '@arbio-station/api-client';
import type { GuestCaseView, TicketServiceClient } from '../types';
import { API_URL } from './config';
import { answerToIntent, newCaseToIntent, newIntentId, reopenToIntent, toGuestCaseView } from './guestMap';
import { getGuestToken } from './guestToken';

const cache = new Map<string, GuestClient>();
/** The guest client for a reservation, or null when this browser has no guest token for it (→ mocks). */
export function guestClientFor(reservationId: string): GuestClient | null {
  const token = getGuestToken(reservationId);
  if (!token) return null;
  const key = `${reservationId}:${token}`;
  let c = cache.get(key);
  if (!c) { c = createGuestClient({ baseUrl: API_URL, token }); cache.set(key, c); }
  return c;
}

/** caseId → reservationId for cases that came from the API (getCase/submit only know the case id). */
const owner = new Map<string, string>();
const last = new Map<string, GuestCaseView>();

async function list(reservationId: string, client: GuestClient): Promise<GuestCaseView[]> {
  const s = await client.status();
  const views = s.tickets.map((v, i) => toGuestCaseView(v, i, reservationId));
  for (const v of views) { owner.set(v.id, reservationId); last.set(v.id, v); }
  return views;
}

/** Ticket client that uses the API when a guest token exists for the reservation, else the mock. */
export function withApi(mock: TicketServiceClient): TicketServiceClient {
  const clientForCase = (caseId: string) => {
    const rid = owner.get(caseId);
    return rid ? { rid, client: guestClientFor(rid) } : null;
  };
  const refreshed = async (rid: string, client: GuestClient, caseId: string): Promise<GuestCaseView> => {
    const views = await list(rid, client);
    return views.find(v => v.id === caseId) ?? views[0] ?? last.get(caseId)!;
  };
  return {
    async listCases(reservationId) {
      const client = guestClientFor(reservationId);
      return client ? list(reservationId, client) : mock.listCases(reservationId);
    },
    async getCase(caseId) {
      const o = clientForCase(caseId);
      if (!o?.client) return mock.getCase(caseId);
      return (await list(o.rid, o.client)).find(v => v.id === caseId) ?? null;
    },
    async submitGuestAction(caseId, action) {
      const o = clientForCase(caseId);
      if (!o?.client) return mock.submitGuestAction(caseId, action);
      const q = last.get(caseId)?.question;
      if (!q || q.id !== action.questionId) throw new Error('unknown question');
      await o.client.intent({ intentId: newIntentId(), ...answerToIntent(caseId, q, action) });
      const next = await refreshed(o.rid, o.client, caseId);
      // The API turns the answer into a proposal for staff; until they act, show the question as answered.
      return next.question?.id === q.id ? { ...next, question: { ...q, answeredOptionId: action.optionId, answeredAt: new Date().toISOString() } } : next;
    },
    async createCase(input) {
      const client = guestClientFor(input.reservationId);
      if (!client) return mock.createCase(input);
      const res = await client.intent({ intentId: newIntentId(), ...newCaseToIntent(input) });
      const views = await list(input.reservationId, client);
      const found = (res.ticketId && views.find(v => v.id === res.ticketId)) || views.at(-1);
      if (found) return found;
      const at = new Date().toISOString();
      return {
        id: res.ticketId ?? `gv-new-${Date.now()}`, reservationId: input.reservationId, title: input.description.slice(0, 80) || 'New report',
        category: input.category, stage: 'reported', ownerLabel: 'Arbio guest team', nextMoment: null, createdAt: at, updatedAt: at,
        updates: [{ at, text: 'We received your report.' }], photos: input.photos, question: null, urgent: false,
      };
    },
    async reopenCase(caseId, note) {
      const o = clientForCase(caseId);
      if (!o?.client) return mock.reopenCase(caseId, note);
      await o.client.intent({ intentId: newIntentId(), ...reopenToIntent(caseId, note) });
      return refreshed(o.rid, o.client, caseId);
    },
  };
}
