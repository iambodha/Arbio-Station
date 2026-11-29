import type { DecisionRequest, DecisionResult, StaffClient } from '@arbio-station/api-client';
import type { DecisionCard, Priority } from '@arbio-station/tickets';

const RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/**
 * The API already orders the inbox (most urgent first). Kept stable here so a live refetch never
 * reshuffles: priority, then the earliest deadline (none last), then the API's own order.
 */
export function orderCards(cards: readonly DecisionCard[]): DecisionCard[] {
  return cards
    .map((c, i) => ({ c, i }))
    .sort(
      (a, b) =>
        RANK[a.c.priority] - RANK[b.c.priority] ||
        (a.c.deadline ? Date.parse(a.c.deadline) : Number.POSITIVE_INFINITY) - (b.c.deadline ? Date.parse(b.c.deadline) : Number.POSITIVE_INFINITY) ||
        a.i - b.i,
    )
    .map((x) => x.c);
}

/** Multi-select batch: one confirm per selected card that is still in the inbox, in inbox order. */
export function batchConfirm(cards: readonly DecisionCard[], selected: ReadonlySet<string>): DecisionRequest[] {
  return cards.filter((c) => selected.has(c.id)).map((c) => ({ cardId: c.id, outcome: 'confirm' as const }));
}

export type CardResult = { ok: true; denials: readonly { rule: string; reason: string }[] } | { ok: false; message: string };

/** Per-card results by card id (the line under each card, including policy denials). */
export function resultsByCard(results: readonly DecisionResult[]): Map<string, CardResult> {
  const m = new Map<string, CardResult>();
  for (const r of results) m.set(r.cardId, r.ok ? { ok: true, denials: r.denials } : { ok: false, message: r.error.message || r.error.code });
  return m;
}

/** Confirm the selected cards in one request; returns per-card results. */
export async function confirmSelected(client: Pick<StaffClient, 'decide'>, cards: readonly DecisionCard[], selected: ReadonlySet<string>): Promise<Map<string, CardResult>> {
  const batch = batchConfirm(cards, selected);
  if (batch.length === 0) return new Map();
  const { results } = await client.decide(batch);
  return resultsByCard(results);
}
