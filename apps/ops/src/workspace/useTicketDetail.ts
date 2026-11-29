import { useCallback, useRef, useState } from 'react';
import type { TicketDetail } from '@arbio-station/api-client';
import { staff } from '../api';
import { useResource } from '../data/useResource';
import { useNotices } from '../live/StreamProvider';
import { touchesTicket } from '../live/targeting';

export interface CommandError {
  readonly error: unknown;
}

/**
 * One open ticket: loads `GET /tickets/:id/detail`, refetches only when a notice touches this
 * ticket, a child or a linked conversation, and routes every command through `run`.
 */
export function useTicketDetail(ticketId: string) {
  const res = useResource<TicketDetail>(() => staff().ticketDetail(ticketId), [ticketId]);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, unknown>>>({});
  const pendingRef = useRef(new Set<string>());
  const reload = res.reload;
  const detail = useRef<TicketDetail | null>(null);
  detail.current = res.data;

  useNotices(
    (notices) => {
      const d = detail.current;
      const related = {
        childIds: d?.children.map((c) => c.ticketId) ?? [],
        conversationIds: d?.conversations.map((c) => c.conversationId) ?? [],
      };
      if (notices.some((n) => touchesTicket(n, ticketId, related))) void reload();
    },
    () => void reload(),
  );

  /** Runs one command at a time per key. Resolves true on success (the detail is refetched). */
  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>): Promise<boolean> => {
      if (pendingRef.current.has(key)) return false;
      pendingRef.current.add(key);
      setPending(new Set(pendingRef.current));
      setErrors(({ [key]: _gone, ...rest }) => rest);
      try {
        await fn();
        await reload();
        return true;
      } catch (e) {
        setErrors((x) => ({ ...x, [key]: e }));
        return false;
      } finally {
        pendingRef.current.delete(key);
        setPending(new Set(pendingRef.current));
      }
    },
    [reload],
  );

  const clearError = useCallback((key: string) => setErrors(({ [key]: _gone, ...rest }) => rest), []);

  return { detail: res.data, error: res.error, loading: res.loading, reload: res.reload, run, pending, errors, clearError };
}

export type TicketDetailState = ReturnType<typeof useTicketDetail>;
