import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { staff } from '../api';
import type { AgentCard } from '../agent/api';
import { useResource } from '../data/useResource';
import { useNotices } from '../live/StreamProvider';
import { touchesInbox } from '../live/targeting';
import { orderCards } from './decide';

export interface InboxState {
  /** null while the first load runs. */
  readonly cards: readonly AgentCard[] | null;
  readonly error: unknown;
  readonly reload: () => Promise<void>;
  /** Tickets with a decision the caller may make now. */
  readonly ticketIds: ReadonlySet<string>;
}

const Ctx = createContext<InboxState | null>(null);

/** One inbox for the whole signed-in app: the nav badge, the queue and "Needs you" all read it. */
export function InboxProvider({ children }: { children: ReactNode }) {
  const res = useResource(() => staff().inbox(), []);
  const cards = useMemo(() => (res.data ? (orderCards(res.data.cards) as AgentCard[]) : null), [res.data]);
  const ticketIds = useMemo(() => new Set((cards ?? []).map((c) => c.ticketId)), [cards]);
  useNotices(
    (notices) => {
      if (notices.some((n) => touchesInbox(n, ticketIds))) void res.reload();
    },
    () => void res.reload(),
  );
  const value = useMemo<InboxState>(() => ({ cards, error: res.error, reload: res.reload, ticketIds }), [cards, res.error, res.reload, ticketIds]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const EMPTY: InboxState = { cards: null, error: null, reload: async () => {}, ticketIds: new Set() };

export const useInbox = (): InboxState => useContext(Ctx) ?? EMPTY;
