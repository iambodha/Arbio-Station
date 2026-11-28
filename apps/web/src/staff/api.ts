import { ApiClientError, createStaffClient, type DecisionRequest, type DecisionResult, type StaffClient } from '@arbio-station/api-client';
import type { DecisionCard, Priority } from '@arbio-station/tickets';
import { API_URL } from '../clients/api/config';

export const staff: StaffClient = createStaffClient({ baseUrl: API_URL });

export const errorText = (e: unknown): string =>
  e instanceof ApiClientError ? e.message || e.code : e instanceof Error ? e.message : String(e);
export const errorCode = (e: unknown): string | null => (e instanceof ApiClientError ? e.code : null);
export const errorStatus = (e: unknown): number | null => (e instanceof ApiClientError ? e.status : null);

export const PRIORITY_ORDER: readonly Priority[] = ['urgent', 'high', 'medium', 'low'];
const RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/**
 * The API already orders the inbox (most urgent first). Kept stable here so a live refetch never
 * reshuffles: priority, then the earliest deadline (none last), then the API's own order.
 */
export function orderCards(cards: readonly DecisionCard[]): DecisionCard[] {
  return cards
    .map((c, i) => ({ c, i }))
    .sort((a, b) =>
      RANK[a.c.priority] - RANK[b.c.priority]
      || (a.c.deadline ? Date.parse(a.c.deadline) : Infinity) - (b.c.deadline ? Date.parse(b.c.deadline) : Infinity)
      || a.i - b.i)
    .map(x => x.c);
}

/** Multi-select batch: one confirm per selected card that is still in the inbox, in inbox order. */
export function batchConfirm(cards: readonly DecisionCard[], selected: ReadonlySet<string>): DecisionRequest[] {
  return cards.filter(c => selected.has(c.id)).map(c => ({ cardId: c.id, outcome: 'confirm' as const }));
}

export type CardResult = { ok: true; denials: readonly { rule: string; reason: string }[] } | { ok: false; message: string };

/** Per-card results by card id (for the line under each card). */
export function resultsByCard(results: readonly DecisionResult[]): Map<string, CardResult> {
  const m = new Map<string, CardResult>();
  for (const r of results) m.set(r.cardId, r.ok ? { ok: true, denials: r.denials } : { ok: false, message: r.error.message || r.error.code });
  return m;
}

/** Confirm the selected cards in one request; returns per-card results. */
export async function confirmSelected(client: Pick<StaffClient, 'decide'>, cards: readonly DecisionCard[], selected: ReadonlySet<string>) {
  const batch = batchConfirm(cards, selected);
  if (batch.length === 0) return new Map<string, CardResult>();
  const { results } = await client.decide(batch);
  return resultsByCard(results);
}

export const isLead = (roles: readonly string[] | undefined) => !!roles?.includes('lead');

export const TEAM_LABEL: Record<string, string> = {
  guest_comm_de_at: 'Guest Communication DE/AT', property_management_de: 'Property Management DE',
  property_management_at: 'Property Management AT', guest_experience: 'Guest Experience', central_ops: 'Central Ops', finops: 'FinOps',
};
export const teamLabel = (t: string | null | undefined) => (t ? TEAM_LABEL[t] ?? t : '—');

const fmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
export const when = (iso: string | null | undefined) => (iso ? fmt.format(new Date(iso)) : '—');

/** Demo presets (Europe/Berlin, CET = UTC+1 on 28 Nov 2026). */
export const DEMO_PRESETS: readonly { label: string; until: string }[] = [
  { label: '10:40', until: '2026-11-28T10:40:00+01:00' },
  { label: '12:00', until: '2026-11-28T12:00:00+01:00' },
  { label: '18:30', until: '2026-11-28T18:30:00+01:00' },
  { label: '23:40', until: '2026-11-28T23:40:00+01:00' },
];
/** `<input type="datetime-local">` value (Berlin wall time) → ISO with the Berlin offset in late November. */
export const berlinLocalToIso = (local: string) => `${local.length === 16 ? `${local}:00` : local}+01:00`;
