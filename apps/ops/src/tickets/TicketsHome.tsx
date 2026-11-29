import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useMatch, useNavigate, useSearchParams } from 'react-router';
import type { DecisionRequest, TicketRow } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { staff } from '../api';
import type { AgentCard } from '../agent/api';
import { StationMark } from '../agent/StationMark';
import { headlineOf, isOneTap } from '../decisions/cardText';
import { type CardResult, confirmSelected, resultsByCard } from '../decisions/decide';
import { cardBtn, cardBtnPrimary } from '../decisions/DecisionCardView';
import { useInbox } from '../decisions/InboxProvider';
import { useDirectory } from '../data/directory';
import { label } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useSession } from '../session/session';
import { useHotkeys } from '../shell/hotkeys';
import { btn, Spinner } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { CreateTicketDialog } from './CreateTicket';
import { DEFAULT_QUERY, type ListQuery, parseQuery, type Segment, SEGMENTS, serializeQuery } from './query';
import { DueText, inSegment, needsYou, PriorityDot, stateLine, ticketLine } from './rows';
import { Segments, SheetToolbar } from './SheetToolbar';
import { useTicketList } from './useTicketList';

/** Fired by the top bar's search icon (and "/" anywhere): focus the ticket search. */
export const SEARCH_EVENT = 'ops:focus-search';

/** What the detail pane gets from the list (keyboard actions on the selected ticket). */
export interface HomeContext {
  readonly rejectTick: number;
  readonly now: Date;
}

/** URL-backed list query. `explicit` is false when the URL names no view (then the default applies). */
export function useSheetQuery(): [ListQuery, (patch: Partial<ListQuery>) => void, boolean] {
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => parseQuery(params), [params]);
  const explicit = params.has('view');
  const update = useCallback(
    (patch: Partial<ListQuery>) => {
      const merged = { ...parseQuery(params), ...patch };
      const next = serializeQuery(merged);
      if (merged.view === DEFAULT_QUERY.view && (params.has('view') || 'view' in patch)) next.set('view', merged.view);
      setParams(next, { replace: true });
    },
    [params, setParams],
  );
  return [query, update, explicit];
}

function useWide(): boolean {
  const q = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

function Row({ r, card, needs, selected, cursor, now, to }: { r: TicketRow; card: AgentCard | undefined; needs: boolean; selected: boolean; cursor: boolean; now: Date; to: string }) {
  const t = useT();
  const loc = useLocale();
  const me = useSession();
  const dir = useDirectory();
  const line = ticketLine(r);
  const state = stateLine(t, loc, r, card, me.staffId, dir.names);
  return (
    <li data-ticket={r.ticketId} className="relative before:absolute before:inset-x-5 before:top-0 before:border-t before:border-[var(--ark-divider)] before:content-[''] first:before:hidden">
      {needs && <i aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-[var(--ark-brand)]" />}
      <Link
        to={to}
        aria-current={selected ? 'true' : undefined}
        className={`ark-focusable mx-2 flex flex-col gap-1 rounded-[12px] px-3 py-2.5 transition-colors ${selected ? 'bg-[var(--ark-background-tint)]' : cursor ? 'bg-[color-mix(in_srgb,var(--ark-background-tint)_60%,transparent)]' : 'hover:bg-[var(--ark-background-tint)]'}`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <PriorityDot p={r.priority} />
          <span className={`min-w-0 flex-1 truncate text-[14px] ${needs ? 'font-medium' : ''}`}>{r.title}</span>
          <DueText dueAt={r.dueAt} now={now} className="text-[13px]" />
        </span>
        <span className="block truncate pl-[18px] text-[13px] text-[var(--ark-text-subtle)]">
          {line && <span>{line} · </span>}
          <span className={state.needs ? 'text-[var(--ark-text-default)]' : ''}>{state.text}</span>
        </span>
      </Link>
    </li>
  );
}

/** "Confirm all safe (n)" in the Needs you header: a short check, then one batch request. */
function BatchConfirm({ cards }: { cards: readonly AgentCard[] }) {
  const t = useT();
  const inbox = useInbox();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [results, setResults] = useState<Map<string, CardResult> | null>(null);
  if (cards.length === 0 && !results) return null;
  const run = () => {
    setBusy(true);
    setError(null);
    confirmSelected(staff(), cards, new Set(cards.map((c) => c.id)))
      .then(
        (m) => {
          setResults(m);
          setAsk(false);
        },
        (e: unknown) => setError(e),
      )
      .finally(() => {
        setBusy(false);
        void inbox.reload();
      });
  };
  const failed = results ? [...results.values()].filter((r) => !r.ok || r.denials.length > 0) : [];
  return (
    <div className="flex flex-col gap-2 px-5 pb-2">
      {!ask && cards.length > 0 && (
        <button type="button" className="ark-focusable self-start rounded-sm text-[13px] underline decoration-[var(--ark-brand)] decoration-2 underline-offset-4 hover:text-[var(--ark-text-default)]" onClick={() => setAsk(true)}>
          {t('home.confirmSafe', { n: cards.length })}
        </button>
      )}
      {ask && (
        <div role="alertdialog" aria-label={t('inbox.confirmAllTitle', { n: cards.length })} className="flex flex-col gap-2.5 rounded-[14px] bg-[var(--ark-background-tint)] p-3.5">
          <p className="m-0 text-[14px]">{t('inbox.confirmAllTitle', { n: cards.length })}</p>
          <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-[13px] text-[var(--ark-text-subtle)]">
            {cards.map((c) => (
              <li key={c.id}>{headlineOf(c)}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <button type="button" className={cardBtnPrimary} onClick={run} disabled={busy}>
              {busy && <Spinner />}
              {t('inbox.confirmAllYes', { n: cards.length })}
            </button>
            <button type="button" className={cardBtn} onClick={() => setAsk(false)} disabled={busy}>{t('common.cancel')}</button>
          </div>
          {error ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, error)}</p> : null}
        </div>
      )}
      {results && (
        <div role="status" className="flex items-start gap-2 text-[13px]">
          <span className="flex-1">
            {t('home.batchDone', { n: [...results.values()].filter((r) => r.ok).length })}
            {failed.map((r, i) =>
              r.ok ? (
                r.denials.map((d) => <span key={`${i}-${d.rule}`} className="block text-[var(--ark-amber)]">{t('decisions.denied', { reason: d.reason })}</span>)
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: results have no other key here.
                <span key={i} className="block text-[var(--ark-red)]">{r.message}</span>
              ),
            )}
          </span>
          <button type="button" className="ark-focusable rounded-sm text-[var(--ark-text-subtle)] underline underline-offset-4" onClick={() => setResults(null)}>{t('common.dismiss')}</button>
        </div>
      )}
    </div>
  );
}

/**
 * Tickets is home: the list on the left (segments, search, filter), the selected ticket on the
 * right. `/t/:id` selects; on narrow screens the ticket is a full page.
 */
export default function TicketsHome() {
  const t = useT();
  const me = useSession();
  const inbox = useInbox();
  const [query, setQuery, explicit] = useSheetQuery();
  const navigate = useNavigate();
  const location = useLocation();
  const selectedId = useMatch('/t/:ticketId')?.params.ticketId ?? null;
  const wide = useWide();
  const [creating, setCreating] = useState(false);
  const [rejectTick, setRejectTick] = useState(0);
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const [cursorId, setCursorId] = useState<string | null>(selectedId);
  const searchRef = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (selectedId) setCursorId(selectedId);
  }, [selectedId]);
  useEffect(() => {
    if (!selectedId) document.title = `${t('nav.tickets')} · ${t('app.title')}`;
  }, [t, selectedId]);

  // Focus the search on request from the top bar.
  useEffect(() => {
    const focus = () => searchRef.current?.focus();
    window.addEventListener(SEARCH_EVENT, focus);
    if ((location.state as { focusSearch?: boolean } | null)?.focusSearch) focus();
    return () => window.removeEventListener(SEARCH_EVENT, focus);
  }, [location.state]);

  const cardsByTicket = useMemo(() => {
    const m = new Map<string, AgentCard>();
    for (const c of inbox.cards ?? []) if (!m.has(c.ticketId)) m.set(c.ticketId, c);
    return m;
  }, [inbox.cards]);

  // Needs you, Station is on it and All share one server query (filtered here), so the default
  // segment can be picked after the rows arrive without a second fetch.
  const list = useTicketList(explicit ? query : { ...query, view: 'all' });
  const allRows = list.rows ?? [];
  const needsN = useMemo(() => {
    const loaded = new Set(allRows.map((r) => r.ticketId));
    const mine = allRows.filter((r) => needsYou(r, me.staffId, inbox.ticketIds)).length;
    return mine + [...inbox.ticketIds].filter((id) => !loaded.has(id)).length;
  }, [allRows, me.staffId, inbox.ticketIds]);

  // The segment: what the URL says, else Needs you when something needs you, else All.
  const isSegment = (v: string): v is Segment => (SEGMENTS as readonly string[]).includes(v);
  const segment: Segment | null = explicit ? (isSegment(query.view) ? query.view : null) : needsN > 0 ? 'needs_you' : 'all';
  const rows = useMemo(() => (segment ? allRows.filter((r) => inSegment(segment, r, me.staffId, inbox.ticketIds)) : allRows), [allRows, segment, me.staffId, inbox.ticketIds]);

  const oneTap = useMemo(() => (inbox.cards ?? []).filter(isOneTap), [inbox.cards]);
  const index = rows.findIndex((r) => r.ticketId === cursorId);
  const cursor = index >= 0 ? rows[index] : undefined;

  useEffect(() => {
    if (!cursorId) return;
    const sel = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(cursorId) : cursorId;
    document.querySelector(`li[data-ticket="${sel}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [cursorId]);

  const hrefOf = useCallback((id: string) => `/t/${encodeURIComponent(id)}${location.search}`, [location.search]);
  const open = useCallback((id: string) => navigate(hrefOf(id), { replace: !!selectedId }), [navigate, hrefOf, selectedId]);

  const move = (d: number) => {
    const next = rows[Math.min(rows.length - 1, Math.max(0, (index < 0 ? -1 : index) + d))] ?? rows[0];
    if (!next) return;
    setCursorId(next.ticketId);
    if (wide) open(next.ticketId);
    if (d > 0 && index >= rows.length - 3 && list.nextCursor) list.loadMore();
  };

  const confirmCursor = async () => {
    const target = cursor?.ticketId ?? selectedId;
    const card = target ? cardsByTicket.get(target) : undefined;
    if (!card) return false;
    const d: DecisionRequest = { cardId: card.id, outcome: 'confirm' };
    try {
      const r = resultsByCard((await staff().decide(d)).results).get(card.id);
      setFlash(r?.ok ? { ok: true, text: t('home.confirmed', { headline: headlineOf(card) }) } : { ok: false, text: r && !r.ok ? r.message : t('common.error') });
    } catch (e) {
      setFlash({ ok: false, text: errorMessage(t, e) });
    }
    void inbox.reload();
    return true;
  };

  useHotkeys({
    '/': () => searchRef.current?.focus(),
    j: () => move(1),
    ArrowDown: () => move(1),
    k: () => move(-1),
    ArrowUp: () => move(-1),
    Enter: (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('button,a,summary,[role=menu]') || !cursor) return false;
      open(cursor.ticketId);
    },
    c: () => {
      const target = cursor?.ticketId ?? selectedId;
      if (!target || !cardsByTicket.has(target)) return false;
      void confirmCursor();
    },
    x: () => {
      const target = cursor?.ticketId ?? selectedId;
      if (!target || !cardsByTicket.has(target)) return false;
      if (target !== selectedId) open(target);
      setRejectTick((n) => n + 1);
    },
    n: () => setCreating(true),
    Escape: () => {
      if (!selectedId) return false;
      navigate(`/${location.search}`);
    },
  });

  const filtered = !!(query.q || query.status.length || query.priority.length || query.team.length || query.assignee.length || query.buildingId);
  const ctx: HomeContext = { rejectTick, now };
  const emptyKey: MessageKey = segment ? (`home.empty.${segment}` as MessageKey) : 'sheet.empty.all';

  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label={t('sheet.label')} className={`flex min-h-0 w-full flex-col lg:w-[460px] lg:shrink-0 lg:border-r lg:border-[var(--ark-divider)] ${selectedId ? 'max-lg:hidden' : ''}`}>
        <div className="flex flex-col gap-2.5 px-4 pb-2 pt-4">
          <Segments value={segment} counts={{ needs_you: needsN }} onChange={(view) => setQuery({ view })} />
          <SheetToolbar query={query} onChange={setQuery} searchRef={searchRef} onCreate={() => setCreating(true)} />
        </div>
        {segment === 'needs_you' && <BatchConfirm cards={oneTap} />}
        {flash && (
          <p role={flash.ok ? 'status' : 'alert'} className={`m-0 flex items-center gap-2 px-5 pb-2 text-[13px] ${flash.ok ? '' : 'text-[var(--ark-red)]'}`}>
            <span className="min-w-0 flex-1 truncate">{flash.ok ? `✓ ${flash.text}` : flash.text}</span>
            <button type="button" className="ark-focusable shrink-0 rounded-sm text-[var(--ark-text-subtle)] underline underline-offset-4" onClick={() => setFlash(null)}>{t('common.dismiss')}</button>
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto pb-4">
          {list.error && !list.rows ? (
            <ErrorState message={errorMessage(t, list.error)} onRetry={list.reload} />
          ) : !list.rows ? (
            <Loading label={t('sheet.loading')} />
          ) : rows.length === 0 ? (
            <div className="px-6 py-10">
              {filtered ? (
                <EmptyState title={t('sheet.emptyFiltered')} body={t('sheet.emptyFilteredBody')} />
              ) : (
                <div className="flex flex-col items-center gap-3 text-center">
                  {segment === 'needs_you' && <StationMark size={28} />}
                  <EmptyState title={t(emptyKey)} body={segment === 'needs_you' ? t('home.emptyNeedsBody') : t('sheet.emptyBody')} />
                </div>
              )}
            </div>
          ) : (
            <>
              {list.error ? <p role="alert" className="m-0 px-5 py-2 text-[13px] text-[var(--ark-red)]">{t('sheet.refreshFailed', { reason: errorMessage(t, list.error) })}</p> : null}
              <ul aria-label={t('sheet.tableLabel')} className="m-0 flex list-none flex-col p-0">
                {rows.map((r) => (
                    <Row
                      key={r.ticketId}
                      r={r}
                      card={cardsByTicket.get(r.ticketId)}
                      needs={needsYou(r, me.staffId, inbox.ticketIds)}
                      selected={r.ticketId === selectedId}
                      cursor={r.ticketId === cursorId}
                      now={now}
                      to={hrefOf(r.ticketId)}
                    />
                ))}
              </ul>
              {(list.nextCursor || list.moreError) && (
                <div className="flex items-center gap-3 px-5 py-3 text-[13px] text-[var(--ark-text-subtle)]">
                  {list.nextCursor && (
                    <button type="button" className={btn} onClick={list.loadMore} disabled={list.loadingMore}>
                      {list.loadingMore && <Spinner />} {t('sheet.loadMore')}
                    </button>
                  )}
                  {list.moreError ? <span role="alert" className="text-[var(--ark-red)]">{errorMessage(t, list.moreError)}</span> : null}
                </div>
              )}
            </>
          )}
        </div>
      </section>
      <div className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${selectedId ? '' : 'max-lg:hidden'}`}>
        <Outlet context={ctx} />
      </div>
      {creating && (
        <CreateTicketDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            navigate(hrefOf(id));
          }}
        />
      )}
      <span className="sr-only" aria-live="polite">{cursor ? `${cursor.title}, ${label(t, 'priority', cursor.priority)}` : ''}</span>
    </div>
  );
}

/** The right pane when nothing is selected. */
export function NoSelection() {
  const t = useT();
  const inbox = useInbox();
  const n = inbox.ticketIds.size;
  return (
    <div className="grid h-full place-items-center px-8">
      <div className="flex max-w-[360px] flex-col items-center gap-3 text-center">
        <StationMark size={32} />
        <p className="ark-t-display-18 m-0">{n > 0 ? t('home.pickNeeds', { n }) : t('home.pick')}</p>
        <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('home.keys')}</p>
      </div>
    </div>
  );
}
