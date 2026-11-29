import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import type { TicketRow } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { MessageSquare, Paperclip, Workflow } from 'lucide-react';
import { useDirectory } from '../data/directory';
import { ago, label, teamLabel } from '../i18n/format';
import { useT, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useHotkeys } from '../shell/hotkeys';
import { btn, NextActorChip, PriorityChip, SlaCell, Spinner, StatusChip } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { CreateTicketDialog } from './CreateTicket';
import { defaultDir, type ListQuery, parseQuery, serializeQuery, type SortKey } from './query';
import { SheetToolbar, ViewTabs } from './SheetToolbar';
import { useTicketList } from './useTicketList';

/** URL-backed sheet query (shareable, survives reload). */
export function useSheetQuery(): [ListQuery, (patch: Partial<ListQuery>) => void] {
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => parseQuery(params), [params]);
  const update = useCallback(
    (patch: Partial<ListQuery>) => setParams(serializeQuery({ ...parseQuery(params), ...patch }), { replace: true }),
    [params, setParams],
  );
  return [query, update];
}

const COLUMNS: { key: MessageKey; sort?: SortKey; className?: string }[] = [
  { key: 'col.ticket' },
  { key: 'col.unit', className: 'max-[1100px]:hidden' },
  { key: 'col.guest', className: 'max-[1280px]:hidden' },
  { key: 'col.priority', sort: 'priority' },
  { key: 'col.status' },
  { key: 'col.next' },
  { key: 'col.due', sort: 'dueAt' },
  { key: 'col.owner', className: 'max-[960px]:hidden' },
  { key: 'col.updated', sort: 'updatedAt', className: 'max-[900px]:hidden' },
];

const muted = 'text-[var(--ark-text-subtle)]';
const cell = 'h-[40px] max-w-[260px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-[var(--ark-divider)] px-2.5';

const channelKey = (c: TicketRow['channel']): MessageKey => `channel.${c}` as MessageKey;

function ownerText(t: T, r: TicketRow): string {
  if (r.assignee) return r.assignee.name;
  return r.owningTeam ? `${teamLabel(t, r.owningTeam)} · ${t('sheet.unassigned')}` : t('sheet.unassigned');
}

export function SheetTable({ rows, selectedId, sort, dir, now, onOpen, onSelect, onSort, names }: {
  rows: readonly TicketRow[];
  selectedId: string | null;
  sort: SortKey | null;
  dir: 'asc' | 'desc';
  now: Date;
  onOpen(id: string): void;
  onSelect(id: string): void;
  onSort(key: SortKey): void;
  names?: ReadonlyMap<string, string>;
}) {
  const t = useT();
  return (
    <table aria-label={t('sheet.tableLabel')} className="w-full min-w-[720px] border-separate border-spacing-0 text-[13px]">
      <thead>
        <tr>
          {COLUMNS.map((c) => {
            const sorted = !!c.sort && c.sort === sort;
            return (
              <th
                key={c.key}
                scope="col"
                aria-sort={sorted ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                className={`sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--ark-divider)] bg-[var(--ark-background)] px-2.5 py-2 text-left font-normal ${c.className ?? ''}`}
              >
                {c.sort ? (
                  <button type="button" onClick={() => onSort(c.sort as SortKey)} className={`ark-focusable font-mono text-[11px] uppercase tracking-[0.02em] ${sorted ? 'text-[var(--ark-text-default)]' : muted}`}>
                    {t(c.key)}
                    {sorted ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                ) : (
                  <span className={`font-mono text-[11px] uppercase tracking-[0.02em] ${muted}`}>{t(c.key)}</span>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const sel = r.ticketId === selectedId;
          const bg = sel ? 'bg-[color-mix(in_srgb,var(--ark-brand)_35%,transparent)]' : 'group-hover:bg-[var(--ark-background-tint)]';
          const td = `${cell} ${bg}`;
          return (
            <tr
              key={r.ticketId}
              data-ticket={r.ticketId}
              aria-current={sel ? 'true' : undefined}
              onClick={() => onSelect(r.ticketId)}
              onDoubleClick={() => onOpen(r.ticketId)}
              className="group cursor-pointer"
            >
              <td className={`${td} ${sel ? 'shadow-[inset_3px_0_0_var(--ark-text-default)]' : ''}`}>
                <a
                  href={`tickets/${encodeURIComponent(r.ticketId)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onOpen(r.ticketId);
                  }}
                  className="ark-focusable font-medium hover:underline"
                >
                  {r.title}
                </a>{' '}
                <small className={`ml-1 font-mono text-[11px] ${muted}`}>{r.ticketId}</small>
                <span className={`ml-2 inline-flex items-center gap-1.5 align-middle ${muted}`}>
                  <span className="sr-only">{t(channelKey(r.channel))}</span>
                  {r.pendingDecisions > 0 && (
                    <span title={t('sheet.pendingDecisions', { n: r.pendingDecisions })} className="rounded bg-[var(--ark-brand)] px-1 font-mono text-[10px] text-[var(--ark-dark-100)]">
                      {t('sheet.decisionsShort', { n: r.pendingDecisions })}
                    </span>
                  )}
                  {r.openChildren > 0 && (
                    <span title={t('sheet.openChildren', { n: r.openChildren })} className="inline-flex items-center gap-0.5 font-mono text-[10px]">
                      <Workflow size={11} aria-hidden />
                      {r.openChildren}
                    </span>
                  )}
                  {r.channel === 'voice' || r.channel === 'chat' ? <MessageSquare size={11} aria-hidden /> : r.channel === 'guest_app' ? <Paperclip size={11} aria-hidden /> : null}
                </span>
              </td>
              <td className={`${td} ${COLUMNS[1]?.className}`}>{r.unitName ?? '—'}</td>
              <td className={`${td} ${muted} ${COLUMNS[2]?.className}`}>{r.guestName ?? '—'}</td>
              <td className={td}><PriorityChip p={r.priority} /></td>
              <td className={td}><StatusChip s={r.status} /></td>
              <td className={td}><NextActorChip actor={r.nextActor} names={names} /></td>
              <td className={td}><SlaCell dueAt={r.dueAt} now={now} /></td>
              <td className={`${td} ${COLUMNS[7]?.className}`}>{ownerText(t, r)}</td>
              <td className={`${td} font-mono text-[11px] ${muted} ${COLUMNS[8]?.className}`}>{ago(r.updatedAt, now, t)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function TicketSheet() {
  const t = useT();
  const [query, setQuery] = useSheetQuery();
  const navigate = useNavigate();
  const location = useLocation();
  const list = useTicketList(query);
  const dir = useDirectory();
  const [selectedId, setSelectedId] = useState<string | null>((location.state as { selected?: string } | null)?.selected ?? null);
  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    document.title = `${t('nav.tickets')} · ${t('app.title')}`;
  }, [t]);

  const rows = list.rows ?? [];
  const index = rows.findIndex((r) => r.ticketId === selectedId);
  const current = index >= 0 ? rows[index] : rows[0];

  useEffect(() => {
    if (!current) return;
    document.querySelector(`tr[data-ticket="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(current.ticketId) : current.ticketId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [current?.ticketId]);

  const open = useCallback(
    (id: string) => navigate(`/tickets/${encodeURIComponent(id)}`, { state: { from: location.search, selected: id } }),
    [navigate, location.search],
  );

  const move = (d: number) => {
    const next = rows[Math.min(rows.length - 1, Math.max(0, (index < 0 ? 0 : index) + d))];
    if (next) setSelectedId(next.ticketId);
    if (d > 0 && index >= rows.length - 3 && list.nextCursor) list.loadMore();
  };

  useHotkeys({
    '/': () => searchRef.current?.focus(),
    j: () => move(1),
    ArrowDown: () => move(1),
    k: () => move(-1),
    ArrowUp: () => move(-1),
    Enter: (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('button,a,summary') || !current) return false;
      open(current.ticketId);
    },
    c: () => setCreating(true),
  });

  const onSort = (s: SortKey) => setQuery({ sort: s, dir: s === query.sort ? (query.dir === 'asc' ? 'desc' : 'asc') : defaultDir(s) });

  return (
    <section aria-label={t('sheet.label')} className="flex min-h-0 flex-1 flex-col">
      <ViewTabs view={query.view} counts={list.viewCounts} onChange={(view) => setQuery({ view })} />
      <SheetToolbar query={query} onChange={setQuery} searchRef={searchRef} onCreate={() => setCreating(true)} />
      <div className="min-h-0 flex-1 overflow-auto">
        {list.error && !list.rows ? (
          <ErrorState message={errorMessage(t, list.error)} onRetry={list.reload} />
        ) : !list.rows ? (
          <Loading label={t('sheet.loading')} />
        ) : rows.length === 0 ? (
          query.q || query.status.length || query.priority.length || query.team.length || query.assignee.length || query.buildingId ? (
            <EmptyState title={t('sheet.emptyFiltered')} body={t('sheet.emptyFilteredBody')} />
          ) : (
            <EmptyState title={t(`sheet.empty.${query.view}` as MessageKey)} body={t('sheet.emptyBody')} />
          )
        ) : (
          <>
            {list.error ? <p role="alert" className="px-4 py-2 text-[13px] text-[var(--ark-red)]">{t('sheet.refreshFailed', { reason: errorMessage(t, list.error) })}</p> : null}
            <SheetTable rows={rows} selectedId={current?.ticketId ?? null} sort={query.sort} dir={query.dir} now={now} onOpen={open} onSelect={setSelectedId} onSort={onSort} names={dir.names} />
            <div className="flex items-center gap-3 px-4 py-3 text-[13px] text-[var(--ark-text-subtle)]">
              <span>{t('sheet.showing', { shown: rows.length, total: Math.max(list.total, rows.length) })}</span>
              {list.nextCursor && (
                <button type="button" className={btn} onClick={list.loadMore} disabled={list.loadingMore}>
                  {list.loadingMore && <Spinner />} {t('sheet.loadMore')}
                </button>
              )}
              {list.moreError ? <span role="alert" className="text-[var(--ark-red)]">{errorMessage(t, list.moreError)}</span> : null}
            </div>
          </>
        )}
      </div>
      {creating && <CreateTicketDialog onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); open(id); }} />}
      <span className="sr-only" aria-live="polite">{current ? `${current.title}, ${label(t, 'priority', current.priority)}` : ''}</span>
    </section>
  );
}
