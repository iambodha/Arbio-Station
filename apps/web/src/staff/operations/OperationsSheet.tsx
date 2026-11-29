import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Loading } from '../../ui/Loading';
import { MOCK_MODE, isProblem, getClient } from '../client';
import type { CaseQuery, OperationsRow, Page, SortKey } from '../types';
import { AiStateChip, ConfidenceBar, PriorityChip, SimBadge, SlaCell, formatShortTimestamp } from '../ui/chips';
import { SheetToolbar, ViewTabs } from './SheetToolbar';
import { applyQuery, DEFAULT_QUERY, viewCounts } from './query';
import { useSheetQuery } from './useSheetQuery';

export { useSheetQuery };

const COLUMNS: { label: string; sort?: SortKey }[] = [
  { label: 'Case', sort: 'title' }, { label: 'Property', sort: 'property' }, { label: 'Guest' }, { label: 'Pri', sort: 'priority' },
  { label: 'AI state' }, { label: 'Next action' }, { label: 'Waiting on' }, { label: 'SLA', sort: 'dueAt' }, { label: 'Owner' },
  { label: 'Conf.', sort: 'confidence' }, { label: 'Ch.' }, { label: 'Updated', sort: 'updatedAt' },
];

const EPOCH_DRIFT_MS = 24 * 3_600_000;
function ago(iso: string, now: Date, demo = false): string {
  const diff = now.getTime() - Date.parse(iso);
  if (demo || Math.abs(diff) > EPOCH_DRIFT_MS) return formatShortTimestamp(iso);
  const m = Math.max(0, Math.round(diff / 60_000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const muted = 'text-[var(--ark-text-subtle)]';
const cell = 'h-[38px] max-w-[240px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-[var(--ark-divider)] px-2.5';

export function SheetTable({ rows, selectedId, sort, dir, now, demo = false, onOpen, onSort }: {
  rows: OperationsRow[]; selectedId: string | null; sort: SortKey; dir: 'asc' | 'desc'; now: Date; demo?: boolean;
  onOpen(caseId: string): void; onSort(key: SortKey): void;
}) {
  return (
    <table aria-label="Operations" className="w-full min-w-[1180px] border-separate border-spacing-0">
      <thead>
        <tr>
          {COLUMNS.map(c => {
            const sorted = c.sort === sort;
            return (
              <th
                key={c.label} scope="col" aria-sort={sorted ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                className="sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--ark-divider)] bg-[var(--ark-background)] px-2.5 py-2 text-left font-normal"
              >
                {c.sort ? (
                  <button type="button" onClick={() => onSort(c.sort!)} className={`ark-focusable font-mono text-[11px] uppercase tracking-[0.02em] ${sorted ? 'text-[var(--ark-text-default)]' : muted}`}>
                    {c.label}{sorted ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                ) : (
                  <span className={`font-mono text-[11px] uppercase tracking-[0.02em] ${muted}`}>{c.label}</span>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map(r => {
          const sel = r.caseId === selectedId;
          const bg = sel ? 'bg-[color-mix(in_srgb,var(--ark-brand)_35%,transparent)]' : 'group-hover:bg-[var(--ark-background-tint)]';
          const td = `${cell} ${bg}`;
          return (
            <tr
              key={r.caseId} data-case={r.caseId} aria-current={sel ? 'true' : undefined} onClick={() => onOpen(r.caseId)}
              className="group cursor-pointer [contain-intrinsic-size:auto_38px] [content-visibility:auto]"
            >
              <td className={`${td} ${sel ? 'shadow-[inset_3px_0_0_var(--ark-text-default)]' : ''}`}>
                <b className="font-medium">{r.title}</b> <small className={`ml-1.5 font-mono text-[11px] ${muted}`}>#{r.ref}</small>{' '}
                <SimBadge mode={r.runtimeMode} />
              </td>
              <td className={td}>{r.property}</td>
              <td className={`${td} ${muted}`}>{r.guestInitials ?? '—'}</td>
              <td className={td}><PriorityChip p={r.priority} /></td>
              <td className={td}><AiStateChip state={r.aiState} reason={r.needsHumanReason} /></td>
              <td className={td}>{r.nextAction}</td>
              <td className={`${td} ${muted}`}>{r.waitingOn ?? '—'}</td>
              <td className={td}><SlaCell dueAt={r.dueAt} now={now} demo={demo} slaRisk={r.slaRisk} /></td>
              <td className={td}>{r.assignee?.initials ?? '—'}</td>
              <td className={td}><ConfidenceBar value={r.confidence} /></td>
              <td className={`${td} ${muted}`}>{cap(r.channel ?? 'unknown')}</td>
              <td className={`${td} font-mono text-[11px] ${muted}`}>{ago(r.updatedAt, now, demo)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Fetches the first page, then follows nextCursor; meta comes from the first page. */
export async function loadAllPages(list: (q: CaseQuery) => Promise<Page<OperationsRow>>, q: CaseQuery): Promise<Page<OperationsRow>> {
  const first = await list(q);
  const data = [...first.data];
  let cursor = first.meta.nextCursor;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor) || seen.size >= 100) throw new Error('Invalid or excessive pagination');
    seen.add(cursor);
    const next = await list({ ...q, cursor });
    data.push(...next.data);
    cursor = next.meta.nextCursor;
  }
  return { data, meta: first.meta };
}

export default function OperationsSheet() {
  const [query, setQuery] = useSheetQuery();
  const navigate = useNavigate();
  const location = useLocation();
  const [page, setPage] = useState<Page<OperationsRow> | null>(null);
  const [resolvedRows, setResolvedRows] = useState<OperationsRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>((location.state as { selected?: string } | null)?.selected ?? null);
  const centre = useRef(selectedId !== null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [me, setMe] = useState('');
  const [demoMode, setDemoMode] = useState(false);

  useEffect(() => {
    let stale = false;
    const client = getClient();
    // Fetch the complete pool: server saved views omit new unassigned cases and do not
    // supply counts. Use the same view predicates for live and mock rows on the web.
    Promise.all([loadAllPages(q => client.listCases(q), DEFAULT_QUERY), client.me()]).then(
      ([p, actor]) => {
        if (stale) return;
        setPage(p);
        setMe(actor.id);
        setDemoMode(actor.session?.runtime.demo === true);
        setError(null);
      },
      (e: unknown) => { if (!stale) setError(isProblem(e) ? e.title : 'Could not load cases'); },
    );
    return () => { stale = true; };
  }, [reload]);

  useEffect(() => {
    if (!MOCK_MODE && query.view !== 'resolved') return;
    let stale = false;
    const client = getClient();
    loadAllPages(q => client.listCases(q), { ...DEFAULT_QUERY, view: 'resolved' }).then(
      p => { if (!stale) setResolvedRows(p.data); },
      () => { /* Keep existing pool if resolved query fails */ },
    );
    return () => { stale = true; };
  }, [query.view, reload]);

  useEffect(() => getClient().subscribe(e => { if (e.type === 'rows.changed') setReload(n => n + 1); }), []);

  const [now, setNow] = useState(() => new Date());
  const pool = useMemo(() => {
    const byId = new Map<string, OperationsRow>();
    for (const r of page?.data ?? []) byId.set(r.caseId, r);
    for (const r of resolvedRows) if (!byId.has(r.caseId)) byId.set(r.caseId, r);
    return [...byId.values()];
  }, [page, resolvedRows]);
  const rows = useMemo(() => applyQuery(pool, query, me, now), [pool, query, me, now]);
  const counts = useMemo(() => viewCounts(pool, query, me, now), [pool, query, me, now]);
  useEffect(() => setNow(new Date()), [page]);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const index = rows.findIndex(r => r.caseId === selectedId);
  const current = index >= 0 ? rows[index] : rows[0];

  useEffect(() => {
    if (!current) return;
    document.querySelector(`tr[data-case="${CSS.escape(current.caseId)}"]`)
      ?.scrollIntoView({ block: centre.current ? 'center' : 'nearest' });
    centre.current = false;
  }, [current?.caseId]);

  const open = useCallback((caseId: string) => navigate(`/staff/cases/${caseId}`, { state: { from: location.search, selected: caseId } }), [navigate, location.search]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.matches('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
      const move = (d: number) => { e.preventDefault(); const next = rows[Math.min(rows.length - 1, Math.max(0, (index < 0 ? 0 : index) + d))]; if (next) setSelectedId(next.caseId); };
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key === 'j' || e.key === 'ArrowDown') move(1);
      else if (e.key === 'k' || e.key === 'ArrowUp') move(-1);
      else if (e.key === 'Enter' && current && !t?.closest('button,a,summary')) open(current.caseId);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [rows, index, current, open]);

  const onSort = (s: SortKey) => setQuery({ sort: s, dir: s === query.sort && query.dir === 'asc' ? 'desc' : 'asc' });

  return (
    <section aria-label="Operations sheet" className="flex min-h-0 flex-1 flex-col">
      <ViewTabs view={query.view} counts={page ? counts : undefined} onChange={view => setQuery({ view })} />
      <SheetToolbar query={query} rows={pool} onChange={setQuery} searchRef={searchRef} />
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? <ErrorState message={error} onRetry={() => setReload(n => n + 1)} />
          : !page ? <Loading />
          : rows.length === 0 ? (
            query.view === 'needs_me'
              ? <EmptyState title="No cases need your attention." body="Check All open for every open case or AI managing for Station’s active work." />
              : query.view === 'resolved'
                ? <EmptyState title="No resolved cases match." body="Completed, cancelled, and failed cases appear here." />
                : <EmptyState title="No cases match." body="Try another view or clear the filters." />
          ) : <SheetTable rows={rows} selectedId={current?.caseId ?? null} sort={query.sort} dir={query.dir} now={now} demo={demoMode} onOpen={open} onSort={onSort} />}
      </div>
    </section>
  );
}
