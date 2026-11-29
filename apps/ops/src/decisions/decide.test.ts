import { describe, expect, it, vi } from 'vitest';
import type { DecisionCard } from '@arbio-station/tickets';
import { batchConfirm, confirmSelected, orderCards } from './decide';

const card = (id: string, priority: DecisionCard['priority'], deadline: string | null): DecisionCard => ({
  id,
  subject: { kind: 'proposal', proposalId: `p-${id}` },
  ticketId: `t-${id}`,
  buildingId: null,
  title: id,
  summary: '',
  recommended: { id: 'o', label: 'Do it', tier: 'one_tap', steps: [], consequences: [] },
  alternatives: [],
  reasons: [],
  consequences: [],
  deadline,
  requiredApprover: { kind: 'none' },
  priority,
  createdAt: '2026-11-28T08:00:00Z',
});

describe('decision inbox', () => {
  it('orders by priority, then the earliest deadline, keeping the API order otherwise', () => {
    const cards = [card('a', 'low', null), card('b', 'urgent', null), card('c', 'urgent', '2026-11-28T10:00:00Z'), card('d', 'high', null), card('e', 'urgent', null)];
    expect(orderCards(cards).map((c) => c.id)).toEqual(['c', 'b', 'e', 'd', 'a']);
  });

  it('batch confirms only the selected cards still in the inbox', () => {
    const cards = [card('a', 'low', null), card('b', 'high', null)];
    expect(batchConfirm(cards, new Set(['b', 'gone']))).toEqual([{ cardId: 'b', outcome: 'confirm' }]);
  });

  it('returns one result per card, with policy denials and failures', async () => {
    const decide = vi.fn(async () => ({
      results: [
        { cardId: 'a', ok: true as const, decisionId: 'd1', ticketId: 't-a', denials: [{ rule: 'finops_limit', reason: 'Above 100 EUR' }] },
        { cardId: 'b', ok: false as const, error: { code: 'FORBIDDEN', message: 'Not your team' } },
      ],
    }));
    const cards = [card('a', 'low', null), card('b', 'high', null)];
    const m = await confirmSelected({ decide }, cards, new Set(['a', 'b']));
    expect(decide).toHaveBeenCalledWith([
      { cardId: 'a', outcome: 'confirm' },
      { cardId: 'b', outcome: 'confirm' },
    ]);
    expect(m.get('a')).toEqual({ ok: true, denials: [{ rule: 'finops_limit', reason: 'Above 100 EUR' }] });
    expect(m.get('b')).toEqual({ ok: false, message: 'Not your team' });
    expect(await confirmSelected({ decide }, cards, new Set())).toEqual(new Map());
  });
});
