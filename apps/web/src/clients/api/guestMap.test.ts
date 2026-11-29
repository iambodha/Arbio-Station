import { type GuestView, TEMPLATES } from '@arbio-station/tickets';
import { describe, expect, it } from 'vitest';
import { initAuth } from '../../auth/session';
import { answerToIntent, newCaseToIntent, newIntentId, reopenToIntent, toGuestCaseView } from './guestMap';
import { captureGuestToken, getGuestToken, tokenKey } from './guestToken';

const gv = (over: Partial<GuestView> = {}): GuestView => ({
  reservationId: 'rsv-198d6c3f0eda', language: 'en', status: 'working_on_it', headline: 'We are working on the shower.',
  nextStep: 'We will update you soon.', timeWindow: null, tips: [], updatedAt: '2026-11-28T10:00:00.000Z', ...over,
});

describe('toGuestCaseView', () => {
  it('maps headline → title, status → stage, nextStep/timeWindow → nextMoment', () => {
    const v = toGuestCaseView(gv({ status: 'waiting_for_partner', timeWindow: { until: '2026-11-28T16:00:00.000Z', text: 'by Sat 16:00' } }), 0, 'rsv-198d6c3f0eda');
    expect(v.title).toBe('We are working on the shower.');
    expect(v.stage).toBe('scheduled');
    expect(v.nextMoment).toEqual({ text: 'We will update you soon. by Sat 16:00', at: '2026-11-28T16:00:00.000Z' });
    expect(v.id).toBe('gv-0');
    expect(v.question).toBeNull();
  });
  it('uses a ticketId when the API sends one', () => {
    expect(toGuestCaseView({ ...gv(), ticketId: 'cas-1' } as GuestView, 3, 'r').id).toBe('cas-1');
  });
  it.each([
    ['received', 'reported'], ['working_on_it', 'in_progress'], ['waiting_for_partner', 'in_progress'], ['waiting_for_you', 'waiting_on_you'],
    ['fixed_please_confirm', 'fixed_pending_confirmation'], ['resolved', 'resolved'], ['closed', 'resolved'],
  ] as const)('%s → %s', (status, stage) => {
    expect(toGuestCaseView(gv({ status }), 0, 'r').stage).toBe(stage);
  });
  it('resolved has no next moment', () => {
    expect(toGuestCaseView(gv({ status: 'resolved' }), 0, 'r').nextMoment).toBeNull();
  });
  it('fix reported → a confirm_fixed question; booking change → accept_move', () => {
    expect(toGuestCaseView(gv({ status: 'fixed_please_confirm' }), 0, 'r').question?.kind).toBe('confirm_fixed');
    expect(toGuestCaseView(gv({ status: 'waiting_for_you', headline: TEMPLATES.en.bookingChange }), 0, 'r').question?.kind).toBe('accept_move');
    expect(toGuestCaseView(gv({ status: 'waiting_for_you' }), 0, 'r').question).toBeNull();
  });
});

describe('answer → intent', () => {
  const fixQ = toGuestCaseView({ ...gv({ status: 'fixed_please_confirm' }), ticketId: 'cas-1' } as GuestView, 0, 'r').question!;
  const moveQ = toGuestCaseView({ ...gv({ status: 'waiting_for_you', headline: TEMPLATES.en.bookingChange }), ticketId: 'cas-2' } as GuestView, 0, 'r').question!;
  it('confirm_fixed', () => {
    expect(answerToIntent('cas-1', fixQ, { questionId: fixQ.id, optionId: 'fixed' })).toEqual({ kind: 'guest_reports_fixed', ticketId: 'cas-1' });
    expect(answerToIntent('cas-1', fixQ, { questionId: fixQ.id, optionId: 'still_broken', note: ' drips ' }))
      .toEqual({ kind: 'guest_reports_still_broken', ticketId: 'cas-1', details: { text: 'drips' } });
    expect(answerToIntent('cas-1', fixQ, { questionId: fixQ.id, optionId: 'nonsense' }).kind).toBe('guest_reports_still_broken');
  });
  it('accept_move', () => {
    expect(answerToIntent('cas-2', moveQ, { questionId: moveQ.id, optionId: 'confirm_move' }).kind).toBe('guest_confirms_move');
    expect(answerToIntent('cas-2', moveQ, { questionId: moveQ.id, optionId: 'decline_move' }).kind).toBe('guest_declines_move');
  });
  it('local ids are not sent as ticketId', () => {
    expect(answerToIntent('gv-0', fixQ, { questionId: fixQ.id, optionId: 'fixed' })).toEqual({ kind: 'guest_reports_fixed' });
    expect(reopenToIntent('gv-1', 'again')).toEqual({ kind: 'guest_reports_still_broken', details: { text: 'again' } });
  });
  it('new issue → guest_reports_problem with details.text', () => {
    const i = newCaseToIntent({ reservationId: 'r', category: 'other', description: 'No hot water', photos: [], urgency: 'urgent', selfFixTried: [] });
    expect(i.kind).toBe('guest_reports_problem');
    expect(i.details?.text).toContain('No hot water');
  });
  it('intent ids match the API pattern', () => {
    expect(newIntentId()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});

describe('guest token capture', () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
  it('stores #t= fragment per reservation and strips it from the URL', () => {
    const s = mem();
    expect(captureGuestToken('http://localhost:5174/s/rsv-198d6c3f0eda/issues?demo=1#t=abc.def&x=1', s)).toBe('/s/rsv-198d6c3f0eda/issues?demo=1#x=1');
    expect(s.m.get(tokenKey('rsv-198d6c3f0eda'))).toBe('abc.def');
    expect(getGuestToken('rsv-198d6c3f0eda', s)).toBe('abc.def');
    expect(getGuestToken('rsv-other', s)).toBeNull();
    expect(captureGuestToken('http://localhost:5174/s/rsv-198d6c3f0eda/issues?demo=1#t=xyz.123', s)).toBe('/s/rsv-198d6c3f0eda/issues?demo=1');
    expect(s.m.get(tokenKey('rsv-198d6c3f0eda'))).toBe('xyz.123');
  });
  it('ignores URLs without a fragment token, query-only ?t=, or outside /s/', () => {
    const s = mem();
    expect(captureGuestToken('http://localhost:5174/s/rsv-1', s)).toBeNull();
    expect(captureGuestToken('http://localhost:5174/s/rsv-1?t=abc.def', s)).toBeNull();
    expect(captureGuestToken('http://localhost:5174/staff#t=x', s)).toBeNull();
    expect(s.m.size).toBe(0);
  });
  it('falls back to getAuth().token when its reservation matches', () => {
    const s = mem();
    const payload = Buffer.from(JSON.stringify({ sub: 'rsv-198d6c3f0eda' })).toString('base64url');
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig_placeholder_12345`;
    initAuth(jwt);
    try {
      expect(getGuestToken('rsv-198d6c3f0eda', s)).toBe(jwt);
      expect(getGuestToken('rsv-other', s)).toBeNull();
    } finally {
      initAuth(null);
    }
  });
});
