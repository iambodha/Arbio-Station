import { IsoSchema } from '@arbio-station/tickets';
import { z } from 'zod';

/**
 * In-process event bus for GET /stream. Notices name what changed (stream, seq, type, time,
 * resource and the ticket or conversation id) and nothing else: no payloads, no personal data.
 * Clients refetch what they need. Strict schema: publishing anything with extra keys throws.
 *
 * The bus keeps a bounded replay window (the last REPLAY_MAX notices and at most REPLAY_MAX_AGE
 * old) so a client that reconnects with Last-Event-ID gets what it missed (CONTRACTS.md §6).
 */
export const StreamNoticeSchema = z.strictObject({
  streamId: z.string().min(1).max(200),
  seq: z.number().int().positive(),
  type: z.string().min(1).max(100),
  occurredAt: IsoSchema,
  resource: z.enum(['ticket', 'conversation', 'station', 'policy']),
  ticketId: z.string().max(200).nullable(),
  conversationId: z.string().max(200).nullable(),
});
export type StreamNotice = z.infer<typeof StreamNoticeSchema>;

export type StreamListener = (notice: StreamNotice) => void;

export const REPLAY_MAX = 10_000;
export const REPLAY_MAX_AGE_MS = 60 * 60 * 1000;

export const noticeId = (n: Pick<StreamNotice, 'streamId' | 'seq'>): string =>
  `${n.streamId}:${n.seq}`;

export interface EventBus {
  publish(notice: StreamNotice): void;
  /** Returns the unsubscribe function. */
  subscribe(listener: StreamListener): () => void;
  subscriberCount(): number;
  /**
   * Notices published after the one with this id, oldest first; null when the id is not in
   * the replay window any more (the client must refetch everything: `reset`).
   */
  since(lastEventId: string, nowMs: number): readonly StreamNotice[] | null;
}

export const createEventBus = (
  options: { readonly maxNotices?: number; readonly maxAgeMs?: number } = {},
): EventBus => {
  const listeners = new Set<StreamListener>();
  const max = options.maxNotices ?? REPLAY_MAX;
  const maxAge = options.maxAgeMs ?? REPLAY_MAX_AGE_MS;
  const window: { readonly at: number; readonly notice: StreamNotice }[] = [];
  return {
    publish: (notice) => {
      const parsed = StreamNoticeSchema.parse(notice);
      window.push({ at: Date.parse(parsed.occurredAt), notice: parsed });
      if (window.length > max) window.splice(0, window.length - max);
      for (const listener of [...listeners]) {
        try {
          listener(parsed);
        } catch {
          // One broken subscriber must not stop the others.
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscriberCount: () => listeners.size,
    since: (lastEventId, nowMs) => {
      const index = window.findLastIndex((w) => noticeId(w.notice) === lastEventId);
      if (index === -1) return null;
      const entry = window[index];
      if (!entry || nowMs - entry.at > maxAge) return null;
      return window.slice(index + 1).map((w) => w.notice);
    },
  };
};
