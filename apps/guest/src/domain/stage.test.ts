import type { GuestTicket } from '@arbio-station/api-client';
import { describe, expect, it } from 'vitest';
import { needsAnswer, stageOf } from './stage';

const tk = (over: Partial<GuestTicket> = {}): GuestTicket => ({
  ticketId: 'cas-1', category: 'other', status: 'received', headline: 'h', nextStep: null, timeWindow: null, tips: [],
  question: null, language: 'en', createdAt: '2026-11-28T08:00:00Z', updatedAt: '2026-11-28T08:00:00Z', ...over,
});

describe('stageOf', () => {
  it.each([
    ['received', 'reported'], ['working_on_it', 'in_progress'], ['waiting_for_partner', 'in_progress'], ['waiting_for_you', 'waiting_on_you'],
    ['fixed_please_confirm', 'fixed_pending_confirmation'], ['resolved', 'resolved'], ['closed', 'resolved'],
  ] as const)('%s → %s', (status, stage) => expect(stageOf(tk({ status }))).toBe(stage));

  it('a partner visit with a time window is scheduled', () => {
    expect(stageOf(tk({ status: 'waiting_for_partner', timeWindow: { until: '2026-11-28T16:00:00Z', text: 'by 16:00' } }))).toBe('scheduled');
  });
});

describe('needsAnswer', () => {
  const q = { kind: 'confirm_fixed' as const, text: 'Is it fixed?', answers: [{ label: 'Yes', intent: 'guest_reports_fixed' as const }] };
  it('picks the oldest open ticket with a question that has answers', () => {
    const a = tk({ ticketId: 'a', question: q, updatedAt: '2026-11-28T09:00:00Z' });
    const b = tk({ ticketId: 'b', question: q, updatedAt: '2026-11-28T07:00:00Z' });
    const closed = tk({ ticketId: 'c', question: q, status: 'closed', updatedAt: '2026-11-28T06:00:00Z' });
    const empty = tk({ ticketId: 'd', question: { ...q, answers: [] }, updatedAt: '2026-11-28T05:00:00Z' });
    expect(needsAnswer([a, b, closed, empty])?.ticketId).toBe('b');
    expect(needsAnswer([tk()])).toBeUndefined();
  });
});
