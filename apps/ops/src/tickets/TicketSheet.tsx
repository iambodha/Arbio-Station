import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import type { TicketRow } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { useInbox } from '../decisions/InboxProvider';
import { useDirectory } from '../data/directory';
import { label, nextActorText, relDue, shortName, stamp, teamLabel } from '../i18n/format';
import { useLocale, useT, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useSession } from '../session/session';
import { useHotkeys } from '../shell/hotkeys';
import { btn, PriorityChip, Spinner, StatusChip } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { CreateTicketDialog } from './CreateTicket';
import { needsMe } from './listState';
import { defaultDir, type ListQuery, parseQuery, type SheetView, serializeQuery, type SortKey } from './query';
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
  { key: 'col.priority', sort: 'priority', className: 'w-[110px]' },
  { key: 'col.status', className: 'w-[170px] max-[900px]:hidden' },
  { key: 'col.who', className: 'w-[200px] max-[700px]:hidden' },
  { key: 'col.due', sort: 'dueAt', className: 'w-[150px]' },
];

const muted = 'text-[var(--ark-text-subtle)]';
const cell = 'border-b border-[var(--ark-divider)] px-3 py-3 align-middle';

export type Who = { kind: 'needs_you' } | { kind: 'you' } | { kind: 'text'; text: string; station?: boolean };

/** "Who's on it": you (when a decision waits for you), a person, a team, or Station. */
export function whoIsOnIt(t: T, r: TicketRow, me: string, decisionTickets: ReadonlySet<string>, names: ReadonlyMap<string, string>): Who {
  if (decisionTickets.has(r.ticketId)) return { kind: 'needs_you' };
  if (r.assignee?.staffId === me) return { kind: 'you' };
  if (r.assignee) return { kind: 'text', text: r.assignee.name };
  const a = r.nextActor;
  if (a?.kind === 'person') return a.id === me ? { kind: 'you' } : { kind: 'text', text: names.get(a.id) ?? nextActorText(t, a, names) };
  if (a?.kind === 'team') return { kind: 'text', text: teamLabel(t, a.id) };
  if (a?.kind === 'guest') return { kind: 'text', text: t('who.guest') };
  if (a?.kind === 'external_party') return { kind: 'text', text: a.id };
  return { kind: 'text', text: t('who.station'), station: true };
}

export function WhoCell({ who }: { who: Who }) {
  const t = useT();
  if (who.kind === 'needs_you')
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ark-brand)] px-2.5 py-[3px] text-[12px] font-medium text-[var(--ark-dark-100)]">{t('who.needsYou')}</span>;
  if (who.kind === 'you') return <span className="font-medium">{t('who.you')}</span>;
  return <span className={`block truncate ${who.station ? muted : ''}`}>{who.text}</span>;
}

export function DueCell({ dueAt, now }: { dueAt: string | null; now: Date }) {
  const t = useT();
  const loc = useLocale();
  if (!dueAt) return <span className={muted}>—</span>;
  const r = relDue(t, dueAt, now);
  return (
    <span className={`whitespace-nowrap tabular-nums ${r.overdue ? 'text-[var(--ark-red)]' : ''}`} title={new Date(dueAt).toLocaleString()}>
      {stamp(dueAt, loc, now)}
      <span className={r.overdue ? '' : muted}> · {r.text}</span>
    </span>
  );
}

export const ticketLine = (r: Pick<TicketRow, 'unitName' | 'guestName'>): string =>
  [r.unitName, r.guestName ? shortName(r.guestName) : null].filter(Boolean).join(' · ');

export function SheetTable({ rows, selectedId, sort, dir, now, onOpen, onSort, whoOf }: {
  rows: readonly TicketRow[];
  selectedId: string | null;
  sort: SortKey | null;
  dir: 'asc' | 'desc';
  now: Date;
  onOpen(id: string): void;
  onSort(key: SortKey): void;
  whoOf(r: TicketRow): Who;
}) {
  const t = useT();
  return (
    <table aria-label={t('sheet.tableLabel')} className="w-full table-fixed border-separate border-spacing-0 text-[14px]">
      <thead>
        <tr>
          {COLUMNS.map((c) => {
            const sorted = !!c.sort && c.sort === sort;
            return (
              <th
                key={c.key}
                scope="col"
                aria-sort={sorted ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                className={`sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--ark-divider-medium)] bg-[var(--ark-background)] px-3 py-2.5 text-left font-normal ${c.className ?? ''}`}
              >
                {c.sort ? (
                  <button type="button" onClick={() => onSort(c.sort as SortKey)} className={`ark-focusable ark-t-mono-11uc ${sorted ? 'text-[var(--ark-text-default)]' : muted}`}>
                    {t(c.key)}
                    {sorted ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                ) : (
                  <span className={`ark-t-mono-11uc ${muted}`}>{t(c.key)}</span>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const sel = r.ticketId === selectedId;
          const bg = sel ? 'bg-[var(--ark-background-tint)]' : 'group-hover:bg-[var(--ark-background-tint)]';
          const td = `${cell} ${bg}`;
          const line = ticketLine(r);
          return (
            <tr key={r.ticketId} data-ticket={r.ticketId} aria-current={sel ? 'true' : undefined} onClick={() => onOpen(r.ticketId)} className="group cursor-pointer">
              <td className={`${td} ${sel ? 'shadow-[inset_3px_0_0_var(--ark-text-default)]' : ''}`}>
                <a
                  href={`tickets/${encodeURIComponent(r.ticketId)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpen(r.ticketId);
                  }}
                  className="ark-focusable block truncate rounded-sm"
                >
                  {r.title}
                </a>
                {line && <span className={`mt-0.5 block truncate text-[12px] ${muted}`}>{line}</span>}
              </td>
              <td className={`${td} ${COLUMNS[1]?.className}`}><PriorityChip p={r.priority} /></td>
              <td className={`${td} text-[13px] ${COLUMNS[2]?.className}`}><StatusChip s={r.status} /></td>
              <td className={`${td} text-[13px] ${COLUMNS[3]?.className}`}><WhoCell who={whoOf(r)} /></td>
              <td className={`${td} text-[13px] ${COLUMNS[4]?.className}`}><DueCell dueAt={r.dueAt} now={now} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function TicketSheet() {
  const t = useT();
  const me = useSession();
  const inbox = useInbox();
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

  const allRows = list.rows ?? [];
  const rows = useMemo(
    () => (query.view === 'needs_me' ? allRows.filter((r) => needsMe(r, me.staffId, inbox.ticketIds)) : allRows),
    [allRows, query.view, me.staffId, inbox.ticketIds],
  );
  const index = rows.findIndex((r) => r.ticketId === selectedId);
  const current = index >= 0 ? rows[index] : undefined;

  const counts = useMemo(() => {
    const c: Partial<Record<SheetView, number>> = { ...(list.viewCounts ?? {}) };
    if (query.view === 'needs_me' && !list.nextCursor) c.needs_me = rows.length;
    else delete c.needs_me;
    return c;
  }, [list.viewCounts, list.nextCursor, query.view, rows.length]);

  useEffect(() => {
    if (!current) return;
    document.querySelector(`tr[data-ticket="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(current.ticketId) : current.ticketId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [current?.ticketId]);

  const open = useCallback(
    (id: string) => navigate(`/tickets/${encodeURIComponent(id)}`, { state: { from: `/tickets${location.search}`, selected: id } }),
    [navigate, location.search],
  );

  const move = (d: number) => {
    const next = rows[Math.min(rows.length - 1, Math.max(0, (index < 0 ? -1 : index) + d))] ?? rows[0];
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
  const filtered = !!(query.q || query.status.length || query.priority.length || query.team.length || query.assignee.length || query.buildingId);
  const whoOf = (r: TicketRow) => whoIsOnIt(t, r, me.staffId, inbox.ticketIds, dir.names);

  return (
    <section aria-label={t('sheet.label')} className="mx-auto flex w-full max-w-[1160px] flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-col gap-4">
        <h1 className="ark-t-display-24 m-0">{t('nav.tickets')}</h1>
        <ViewTabs view={query.view} counts={counts} onChange={(view) => setQuery({ view })} />
        <SheetToolbar query={query} onChange={setQuery} searchRef={searchRef} onCreate={() => setCreating(true)} />
      </div>
      <div>
        {list.error && !list.rows ? (
          <ErrorState message={errorMessage(t, list.error)} onRetry={list.reload} />
        ) : !list.rows ? (
          <Loading label={t('sheet.loading')} />
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState title={t('sheet.emptyFiltered')} body={t('sheet.emptyFilteredBody')} />
          ) : (
            <EmptyState title={t(`sheet.empty.${query.view}` as MessageKey)} body={t('sheet.emptyBody')} />
          )
        ) : (
          <>
            {list.error ? <p role="alert" className="m-0 py-2 text-[13px] text-[var(--ark-red)]">{t('sheet.refreshFailed', { reason: errorMessage(t, list.error) })}</p> : null}
            <SheetTable rows={rows} selectedId={current?.ticketId ?? null} sort={query.sort} dir={query.dir} now={now} onOpen={open} onSort={onSort} whoOf={whoOf} />
            <div className="flex items-center gap-3 py-3 text-[13px] text-[var(--ark-text-subtle)]">
              <span>{query.view === 'needs_me' ? t('sheet.shown', { n: rows.length }) : t('sheet.showing', { shown: rows.length, total: Math.max(list.total, rows.length) })}</span>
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
      {creating && (
        <CreateTicketDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            open(id);
          }}
        />
      )}
      <span className="sr-only" aria-live="polite">{current ? `${current.title}, ${label(t, 'priority', current.priority)}` : ''}</span>
    </section>
  );
}
