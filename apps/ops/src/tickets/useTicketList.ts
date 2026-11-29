import { useCallback, useEffect, useRef, useState } from 'react';
import type { StreamNotice, TicketList, TicketRow, TicketView } from '@arbio-station/api-client';
import { errorStatus, staff } from '../api';
import { useNotices } from '../live/StreamProvider';
import { planRowRefresh } from '../live/targeting';
import { useSession } from '../session/session';
import { mergeFirstPage, removeRow, replaceRow, stillMatches } from './listState';
import { type ListQuery, toTicketQuery } from './query';

export const PAGE_SIZE = 50;

export interface TicketListState {
  readonly rows: readonly TicketRow[] | null;
  readonly total: number;
  readonly viewCounts: Readonly<Record<TicketView, number>> | null;
  readonly nextCursor: string | null;
  readonly error: unknown;
  readonly loadingMore: boolean;
  readonly moreError: unknown;
  readonly reload: () => void;
  readonly loadMore: () => void;
}

/**
 * Server-side list with cursor paging. Live updates are targeted: a notice for a row on screen
 * refetches that row (and the view counts); a notice for any other ticket refetches page one.
 */
export function useTicketList(query: ListQuery): TicketListState {
  const me = useSession();
  // Keyed by what the server sees: switching between computed segments never refetches.
  const key = JSON.stringify(toTicketQuery(query));
  const [rows, setRows] = useState<TicketRow[] | null>(null);
  const [meta, setMeta] = useState<TicketList['meta'] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const seq = useRef(0);
  const firstPageSize = useRef(0);
  const rowsRef = useRef<TicketRow[] | null>(null);
  rowsRef.current = rows;
  const queryRef = useRef(query);
  queryRef.current = query;

  const loadFirst = useCallback(async (mode: 'replace' | 'merge') => {
    const mine = ++seq.current;
    try {
      const page = await staff().tickets(toTicketQuery(queryRef.current, undefined, PAGE_SIZE));
      if (mine !== seq.current) return;
      setRows((prev) => (mode === 'merge' && prev ? mergeFirstPage(prev, firstPageSize.current, page.data) : [...page.data]));
      if (mode === 'replace' || firstPageSize.current === 0) setNextCursor(page.meta.nextCursor);
      firstPageSize.current = page.data.length;
      setMeta(page.meta);
      setError(null);
    } catch (e) {
      if (mine === seq.current) setError(e);
    }
  }, []);

  useEffect(() => {
    setRows(null);
    setMeta(null);
    setNextCursor(null);
    setMoreError(null);
    firstPageSize.current = 0;
    void loadFirst('replace');
  }, [key, loadFirst]);

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return;
    const mine = seq.current;
    setLoadingMore(true);
    setMoreError(null);
    staff()
      .tickets(toTicketQuery(queryRef.current, nextCursor, PAGE_SIZE))
      .then(
        (page) => {
          if (mine !== seq.current) return;
          setRows((prev) => {
            const seen = new Set((prev ?? []).map((r) => r.ticketId));
            return [...(prev ?? []), ...page.data.filter((r) => !seen.has(r.ticketId))];
          });
          setNextCursor(page.meta.nextCursor);
        },
        (e: unknown) => mine === seq.current && setMoreError(e),
      )
      .finally(() => setLoadingMore(false));
  }, [nextCursor, loadingMore]);

  const refreshCounts = useCallback(async () => {
    try {
      const page = await staff().tickets(toTicketQuery(queryRef.current, undefined, 1));
      setMeta((m) => (m ? { ...m, viewCounts: page.meta.viewCounts, total: page.meta.total } : page.meta));
    } catch {
      // Counts are a convenience; the rows already show the change.
    }
  }, []);

  const refreshRow = useCallback(
    async (ticketId: string) => {
      try {
        const d = await staff().ticketDetail(ticketId);
        setRows((prev) => {
          if (!prev) return prev;
          return stillMatches(d.row, queryRef.current, me) ? replaceRow(prev, d.row) : removeRow(prev, ticketId);
        });
      } catch (e) {
        if (errorStatus(e) === 404) setRows((prev) => (prev ? removeRow(prev, ticketId) : prev));
      }
    },
    [me],
  );

  useNotices(
    (notices: StreamNotice[]) => {
      const loaded = new Set((rowsRef.current ?? []).map((r) => r.ticketId));
      const rowIds = new Set<string>();
      let page = false;
      for (const n of notices) {
        const plan = planRowRefresh(n, loaded);
        if (plan.kind === 'row') rowIds.add(plan.ticketId);
        else if (plan.kind === 'page') page = true;
      }
      if (page) void loadFirst('merge');
      for (const id of rowIds) void refreshRow(id);
      if (rowIds.size && !page) void refreshCounts();
    },
    () => void loadFirst('replace'),
  );

  return {
    rows,
    total: meta?.total ?? 0,
    viewCounts: meta?.viewCounts ?? null,
    nextCursor,
    error,
    loadingMore,
    moreError,
    reload: () => void loadFirst('replace'),
    loadMore,
  };
}
