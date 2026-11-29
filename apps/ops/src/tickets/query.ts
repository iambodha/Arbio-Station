import type { TicketQuery, TicketView } from '@arbio-station/api-client';
import type { CaseStatus, Priority, TeamId } from '@arbio-station/tickets';

/** The operations sheet's query, as it lives in the URL. The server does the filtering. */
/**
 * Views. The three segments `needs_you`, `on_it` and `waiting` are computed here from the rows
 * (the server sees them as `all`, `waiting` with a status filter). The server views stay valid
 * so older links keep working.
 */
export type Segment = 'needs_you' | 'on_it' | 'waiting' | 'sla_risk' | 'all' | 'done';
export type SheetView = TicketView | Exclude<Segment, 'all'>;
/** Statuses of the "Done" segment (finished tickets, newest first). */
export const DONE: readonly CaseStatus[] = ['resolved_pending_guest_notice', 'closed', 'cancelled'];

export interface ListQuery {
  readonly view: SheetView;
  readonly q: string;
  readonly status: readonly CaseStatus[];
  readonly priority: readonly Priority[];
  readonly team: readonly TeamId[];
  /** staffIds or 'unassigned' */
  readonly assignee: readonly string[];
  readonly buildingId: string | null;
  readonly includeClosed: boolean;
  /** null = server default (priority desc, then dueAt asc). */
  readonly sort: SortKey | null;
  readonly dir: 'asc' | 'desc';
}

export type SortKey = NonNullable<TicketQuery['sort']>;

export const SEGMENTS: readonly Segment[] = ['needs_you', 'on_it', 'waiting', 'sla_risk', 'all', 'done'];
const ALL_VIEWS: readonly SheetView[] = ['all', 'needs_you', 'on_it', 'waiting', 'sla_risk', 'done', 'mine', 'my_team', 'urgent', 'waiting_on_guest', 'overdue'];
/** Statuses of the "Waiting" segment. */
export const WAITING: readonly CaseStatus[] = ['waiting_on_guest', 'waiting_on_external', 'awaiting_approval'];
export const SORTS: readonly SortKey[] = ['priority', 'dueAt', 'updatedAt', 'createdAt'];
export const PRIORITIES: readonly Priority[] = ['urgent', 'high', 'medium', 'low'];
export const STATUSES: readonly CaseStatus[] = [
  'open',
  'in_progress',
  'awaiting_approval',
  'waiting_on_guest',
  'waiting_on_external',
  'fix_reported',
  'resolved_pending_guest_notice',
  'closed',
  'cancelled',
  'merged',
];
export const TEAMS: readonly TeamId[] = [
  'guest_comm_de_at',
  'property_management_de',
  'property_management_at',
  'guest_experience',
  'central_ops',
  'finops',
];

export const DEFAULT_QUERY: ListQuery = {
  view: 'all',
  q: '',
  status: [],
  priority: [],
  team: [],
  assignee: [],
  buildingId: null,
  includeClosed: false,
  sort: null,
  dir: 'desc',
};

/** Default direction per column: priority high→low, times newest first, due soonest first. */
export const defaultDir = (s: SortKey): 'asc' | 'desc' => (s === 'dueAt' ? 'asc' : 'desc');

const pick = <V extends string>(v: string | null, allowed: readonly V[], fallback: V): V =>
  (allowed as readonly string[]).includes(v ?? '') ? (v as V) : fallback;
const list = (v: string | null) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const pickAll = <V extends string>(v: string | null, allowed: readonly V[]): V[] =>
  [...new Set(list(v))].filter((s): s is V => (allowed as readonly string[]).includes(s));
const SAFE_ID = /^[A-Za-z0-9._:-]{1,120}$/;

/** Unknown or invalid params fall back to the defaults (a shared link never breaks the sheet). */
export function parseQuery(p: URLSearchParams): ListQuery {
  const sortRaw = p.get('sort');
  const sort = sortRaw && (SORTS as readonly string[]).includes(sortRaw) ? (sortRaw as SortKey) : null;
  const building = p.get('building');
  return {
    view: pick(p.get('view') === 'needs_me' ? 'needs_you' : p.get('view'), ALL_VIEWS, DEFAULT_QUERY.view),
    q: (p.get('q') ?? '').slice(0, 200),
    status: pickAll(p.get('status'), STATUSES),
    priority: pickAll(p.get('pri'), PRIORITIES),
    team: pickAll(p.get('team'), TEAMS),
    assignee: [...new Set(list(p.get('who')))].filter((s) => SAFE_ID.test(s)),
    buildingId: building && SAFE_ID.test(building) ? building : null,
    includeClosed: p.get('closed') === '1',
    sort,
    dir: pick(p.get('dir'), ['asc', 'desc'] as const, sort ? defaultDir(sort) : DEFAULT_QUERY.dir),
  };
}

/** Defaults are left out, so the plain sheet has a clean URL. */
export function serializeQuery(q: ListQuery): URLSearchParams {
  const p = new URLSearchParams();
  if (q.view !== DEFAULT_QUERY.view) p.set('view', q.view);
  if (q.q.trim()) p.set('q', q.q.trim());
  const multi: [string, readonly string[]][] = [
    ['status', q.status],
    ['pri', q.priority],
    ['team', q.team],
    ['who', q.assignee],
  ];
  for (const [k, v] of multi) if (v.length) p.set(k, v.join(','));
  if (q.buildingId) p.set('building', q.buildingId);
  if (q.includeClosed) p.set('closed', '1');
  if (q.sort) {
    p.set('sort', q.sort);
    if (q.dir !== defaultDir(q.sort)) p.set('dir', q.dir);
  }
  return p;
}

/** The `GET /tickets` query for one page. */
export function toTicketQuery(q: ListQuery, cursor?: string, limit = 50): TicketQuery {
  const statusAsksForClosed = q.status.some((s) => s === 'closed' || s === 'cancelled' || s === 'merged');
  const local = q.view === 'needs_you' || q.view === 'on_it' || q.view === 'waiting' || q.view === 'sla_risk' || q.view === 'done';
  const done = q.view === 'done';
  const status =
    q.view === 'waiting'
      ? q.status.length ? q.status.filter((s) => WAITING.includes(s)) : WAITING
      : done
        ? q.status.length ? q.status.filter((s) => DONE.includes(s)) : DONE
        : q.status;
  return {
    view: local ? 'all' : (q.view as TicketView),
    ...(q.q.trim() ? { q: q.q.trim() } : {}),
    ...(status.length ? { status } : {}),
    ...(q.priority.length ? { priority: q.priority } : {}),
    ...(q.team.length ? { team: q.team } : {}),
    ...(q.assignee.length ? { assignee: q.assignee } : {}),
    ...(q.buildingId ? { buildingId: q.buildingId } : {}),
    ...(q.includeClosed || statusAsksForClosed || done ? { includeClosed: true } : {}),
    ...(q.sort ? { sort: q.sort, dir: q.dir } : done ? { sort: 'updatedAt' as const, dir: 'desc' as const } : {}),
    ...(cursor ? { cursor } : {}),
    limit,
  };
}

/** Number of active filters (for the "Clear filters" link). */
export const activeFilters = (q: ListQuery): number =>
  q.status.length + q.priority.length + q.team.length + q.assignee.length + (q.buildingId ? 1 : 0) + (q.includeClosed ? 1 : 0);
