import { createStaffClient } from '@arbio-station/api-client';
import type { DecisionCard } from '@arbio-station/tickets';
import { describe, expect, it } from 'vitest';
import { batchConfirm, berlinLocalToIso, confirmSelected, isLead, orderCards } from './api';

const card = (id: string, priority: DecisionCard['priority'], deadline: string | null = null): DecisionCard => ({
  id, subject: { kind: 'proposal', proposalId: `pro-${id}` }, ticketId: `cas-${id}`, buildingId: null, title: id, summary: '',
  recommended: { id: 'recommended', label: 'Do it', tier: 'one_tap', steps: [], consequences: [] }, alternatives: [], reasons: [],
  consequences: [], deadline, requiredApprover: { kind: 'none' }, priority, createdAt: '2026-11-28T09:00:00.000Z',
});

describe('inbox ordering', () => {
  it('priority first, then earliest deadline (none last), then API order', () => {
    const cards = [card('a', 'low'), card('b', 'urgent'), card('c', 'high', '2026-11-28T12:00:00Z'), card('d', 'high', '2026-11-28T11:00:00Z'), card('e', 'high'), card('f', 'urgent')];
    expect(orderCards(cards).map(c => c.id)).toEqual(['b', 'f', 'd', 'c', 'e', 'a']);
  });
});

describe('batch confirm', () => {
  const cards = [card('a', 'urgent'), card('b', 'high'), card('c', 'low')];
  it('only selected cards still in the inbox, in inbox order', () => {
    expect(batchConfirm(cards, new Set(['c', 'gone', 'a']))).toEqual([{ cardId: 'a', outcome: 'confirm' }, { cardId: 'c', outcome: 'confirm' }]);
  });
  it('sends one request and maps 207 per-card results with denials', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ results: [
        { cardId: 'a', ok: true, decisionId: 'dec-1', ticketId: 'cas-a', denials: [{ rule: 'needs_lead', reason: 'A lead must approve the refund' }] },
        { cardId: 'c', ok: false, error: { code: 'CONFLICT', message: 'Card already decided' } },
      ] }), { status: 207, headers: { 'content-type': 'application/json' } });
    };
    const client = createStaffClient({ baseUrl: 'http://api.test', fetch });
    const res = await confirmSelected(client, cards, new Set(['a', 'c']));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://api.test/decisions');
    expect(calls[0]!.body).toEqual({ decisions: [{ cardId: 'a', outcome: 'confirm' }, { cardId: 'c', outcome: 'confirm' }] });
    expect(res.get('a')).toEqual({ ok: true, denials: [{ rule: 'needs_lead', reason: 'A lead must approve the refund' }] });
    expect(res.get('c')).toEqual({ ok: false, message: 'Card already decided' });
  });
  it('nothing selected → no request', async () => {
    const client = createStaffClient({ baseUrl: 'http://api.test', fetch: async () => { throw new Error('no call expected'); } });
    expect((await confirmSelected(client, cards, new Set())).size).toBe(0);
  });
});

describe('helpers', () => {
  it('lead role and Berlin times', () => {
    expect(isLead(['lead'])).toBe(true);
    expect(isLead(undefined)).toBe(false);
    expect(new Date(berlinLocalToIso('2026-11-28T23:40')).toISOString()).toBe('2026-11-28T22:40:00.000Z');
  });
});
