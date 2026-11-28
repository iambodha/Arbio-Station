import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Loading } from '../../ui/Loading';
import { getClient } from '../client';
import type { CaseQuery, LiveState, OperationsRow, Page, SortKey } from '../types';
import { AiStateChip, ConfidenceBar, PriorityChip, SimBadge, SlaCell } from '../ui/chips';
import { SheetToolbar, ViewTabs } from './SheetToolbar';
import { serializeQuery } from './query';
import { useSheetQuery } from './useSheetQuery';

export { useSheetQuery };

const COLUMNS: { label: string; sort?: SortKey }[] = [
  { label: 'Case', sort: 'title' }, { label: 'Property', sort: 'property' }, { label: 'Guest' }, { label: 'Pri', sort: 'priority' },
  { label: 'AI state' }, { label: 'Next action' }, { label: 'Waiting on' }, { label: 'SLA', sort: 'dueAt' }, { label: 'Owner' },
  { label: 'Conf.', sort: 'confidence' }, { label: 'Ch.' }, { label: 'Updated', sort: 'updatedAt' },
];

function ago(iso: string, now: Date): string {
  const m = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const muted = 'text-[var(--ark-text-subtle)]';
const cell = 'h-[38px] max-w-[240px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-[var(--ark-divider)] px-2.5';

export function SheetTable({ rows, selectedId, sort, dir, now, onOpen, onSort }: {
  rows: OperationsRow[]; selectedId: string | null; sort: SortKey; dir: 'asc' | 'desc'; now: Date;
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
              <td className={td}><SlaCell dueAt={r.dueAt} now={now} /></td>
              <td className={td}>{r.assignee?.initials ?? '—'}</td>
              <td className={td}><ConfidenceBar value={r.confidence} /></td>
              <td className={`${td} ${muted}`}>{cap(r.channel)}</td>
              <td className={`${td} font-mono text-[11px] ${muted}`}>{ago(r.updatedAt, now)}</td>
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
  while (cursor) {
    const next = await list({ ...q, cursor });
    data.push(...next.data);
    cursor = next.meta.nextCursor;
  }
  return { data, meta: first.meta };
}

const LIVE: Record<LiveState, string> = { live: 'Live', reconnecting: 'Reconnecting…', stale: 'Stale' };
const LIVE_DOT: Record<LiveState, string> = { live: 'bg-[#3fa66b]', reconnecting: 'bg-[var(--ark-amber)]', stale: 'bg-[var(--ark-red)]' };

export default function OperationsSheet() {
  const [query, setQuery] = useSheetQuery();
  const navigate = useNavigate();
  const location = useLocation();
  const [page, setPage] = useState<Page<OperationsRow> | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [live, setLive] = useState<LiveState>('live');
  const [selectedId, setSelectedId] = useState<string | null>((location.state as { selected?: string } | null)?.selected ?? null);
  const centre = useRef(selectedId !== null);
  const searchRef = useRef<HTMLInputElement>(null);
  const key = serializeQuery(query).toString();

  useEffect(() => {
    let stale = false;
    const client = getClient();
    loadAllPages(q => client.listCases(q), query).then(
      p => { if (!stale) { setPage(p); setError(false); } },
      () => { if (!stale) setError(true); },
    );
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the serialised query
  }, [key, reload]);

  useEffect(() => getClient().subscribe(e => { if (e.type === 'rows.changed') setReload(n => n + 1); }, setLive), []);

  const rows = useMemo(() => page?.data ?? [], [page]);
  const now = useMemo(() => new Date(), [page]);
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
      <div className="flex items-end justify-between">
        <ViewTabs view={query.view} counts={page?.meta.viewCounts} onChange={view => setQuery({ view })} />
        <span className={`inline-flex items-center gap-1.5 px-4 pb-2 text-xs ${muted}`} role="status">
          <i aria-hidden className={`inline-block h-[7px] w-[7px] rounded-full ${LIVE_DOT[live]} ${live === 'live' ? 'motion-safe:animate-pulse' : ''}`} />
          {LIVE[live]}
        </span>
      </div>
      <SheetToolbar query={query} rows={rows} onChange={setQuery} searchRef={searchRef} />
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? <ErrorState onRetry={() => setReload(n => n + 1)} />
          : !page ? <Loading />
          : rows.length === 0 ? (
            query.view === 'needs_me'
              ? <EmptyState title="Nothing here. Station is handling everything in this view." />
              : <EmptyState title="No cases match." body="Try another view or clear the filters." />
          ) : <SheetTable rows={rows} selectedId={current?.caseId ?? null} sort={query.sort} dir={query.dir} now={now} onOpen={open} onSort={onSort} />}
      </div>
    </section>
  );
}
