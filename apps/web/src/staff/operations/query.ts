import { TERMINAL_STATES } from '../types';
import type { AiState, CaseQuery, OperationsRow, Priority, SortKey, ViewId } from '../types';

export const DEFAULT_QUERY: CaseQuery = {
  view: 'needs_me', search: '', sort: 'priority', dir: 'asc',
  filters: { property: [], priority: [], aiState: [], assignee: [] }, cursor: null,
};

const VIEWS: readonly ViewId[] = ['needs_me', 'ai_managing', 'waiting', 'sla_risk', 'all'];
const SORTS: readonly SortKey[] = ['priority', 'dueAt', 'updatedAt', 'confidence', 'property', 'title'];
const PRIORITIES: readonly Priority[] = ['P1', 'P2', 'P3', 'urgent', 'high', 'medium', 'low'];
const AI_STATES: readonly AiState[] = ['investigating', 'acting', 'waiting_external', 'needs_human', 'verifying', 'paused', 'done', 'working', 'waiting_on_tool', 'awaiting_approval', 'idle', 'paused_by_human', 'degraded'];
const PRI_RANK: Record<Priority, number> = { P1: 0, P2: 1, P3: 2, urgent: 0, high: 1, medium: 2, low: 3 };
const SLA_RISK_MS = 30 * 60_000;

const isTerminal = (r: OperationsRow) => TERMINAL_STATES.includes(r.caseState);
const time = (iso: string) => Date.parse(iso);

export function matchesView(row: OperationsRow, view: ViewId, me: string, now: Date): boolean {
  switch (view) {
    case 'needs_me':
      return (row.aiState === 'needs_human' || row.pendingApprovals > 0) && (row.assignee === null || row.assignee.id === me);
    case 'ai_managing':
      return (row.aiState === 'investigating' || row.aiState === 'acting' || row.aiState === 'verifying') && row.pendingApprovals === 0;
    case 'waiting':
      return row.aiState === 'waiting_external';
    case 'sla_risk':
      return !isTerminal(row) && row.dueAt !== null && time(row.dueAt) <= now.getTime() + SLA_RISK_MS;
    case 'all':
      return true;
  }
}

/** Everything except the view predicate: terminal hiding, filters, search. */
function base<T extends OperationsRow>(rows: readonly T[], q: CaseQuery): T[] {
  const f = q.filters;
  const needle = q.search.trim().toLowerCase();
  const showTerminal = f.aiState.includes('done');
  return rows.filter(r =>
    (showTerminal || !isTerminal(r)) &&
    (!f.property.length || f.property.includes(r.property)) &&
    (!f.priority.length || f.priority.includes(r.priority)) &&
    (!f.aiState.length || f.aiState.includes(r.aiState)) &&
    (!f.assignee.length || f.assignee.includes(r.assignee?.id ?? 'unassigned')) &&
    (!needle || [r.title, r.ref, r.property, r.nextAction, r.guestInitials ?? ''].some(s => s.toLowerCase().includes(needle))));
}

const byDueAsc = (a: OperationsRow, b: OperationsRow) =>
  a.dueAt === b.dueAt ? 0 : a.dueAt === null ? 1 : b.dueAt === null ? -1 : time(a.dueAt) - time(b.dueAt);

function primary(key: SortKey, a: OperationsRow, b: OperationsRow): number {
  switch (key) {
    case 'priority': return PRI_RANK[a.priority] - PRI_RANK[b.priority];
    case 'dueAt': return byDueAsc(a, b);
    case 'updatedAt': return time(a.updatedAt) - time(b.updatedAt);
    case 'confidence': return (a.confidence ?? -1) - (b.confidence ?? -1);
    case 'property': return a.property.localeCompare(b.property);
    case 'title': return a.title.localeCompare(b.title);
  }
}

export function applyQuery<T extends OperationsRow>(rows: readonly T[], q: CaseQuery, me: string, now: Date): T[] {
  const sign = q.dir === 'asc' ? 1 : -1;
  return base(rows, q)
    .filter(r => matchesView(r, q.view, me, now))
    .sort((a, b) =>
      sign * primary(q.sort, a, b) || byDueAsc(a, b) || time(b.updatedAt) - time(a.updatedAt) || a.caseId.localeCompare(b.caseId));
}

export function viewCounts(rows: readonly OperationsRow[], q: CaseQuery, me: string, now: Date): Record<ViewId, number> {
  const pool = base(rows, q);
  return Object.fromEntries(VIEWS.map(v => [v, pool.filter(r => matchesView(r, v, me, now)).length])) as Record<ViewId, number>;
}

const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T => (allowed as readonly string[]).includes(v ?? '') ? (v as T) : fallback;
const list = (v: string | null) => (v ?? '').split(',').map(s => s.trim()).filter(Boolean);
const pickAll = <T extends string>(v: string | null, allowed: readonly T[]): T[] => list(v).filter((s): s is T => (allowed as readonly string[]).includes(s));

export function parseQuery(p: URLSearchParams): CaseQuery {
  return {
    view: pick(p.get('view'), VIEWS, DEFAULT_QUERY.view),
    search: p.get('q') ?? '',
    sort: pick(p.get('sort'), SORTS, DEFAULT_QUERY.sort),
    dir: pick(p.get('dir'), ['asc', 'desc'] as const, 'asc'),
    filters: { property: list(p.get('prop')), priority: pickAll(p.get('pri'), PRIORITIES), aiState: pickAll(p.get('ai'), AI_STATES), assignee: list(p.get('who')) },
    cursor: null,
  };
}

export function serializeQuery(q: CaseQuery): URLSearchParams {
  const p = new URLSearchParams();
  if (q.view !== DEFAULT_QUERY.view) p.set('view', q.view);
  if (q.search) p.set('q', q.search);
  if (q.sort !== DEFAULT_QUERY.sort) p.set('sort', q.sort);
  if (q.dir !== DEFAULT_QUERY.dir) p.set('dir', q.dir);
  const multi: [string, string[]][] = [['prop', q.filters.property], ['pri', q.filters.priority], ['ai', q.filters.aiState], ['who', q.filters.assignee]];
  for (const [k, v] of multi) if (v.length) p.set(k, v.join(','));
  return p;
}
