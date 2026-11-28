import { IsoSchema } from '@arbio-station/tickets';
import { z } from 'zod';
import type { AppendedEvent } from '../store/postgres-event-store.js';

/**
 * In-process event bus for GET /stream. Notices name what changed (stream, seq, type, time)
 * and nothing else: no payloads, no personal data. Clients refetch what they need.
 * Strict schema: publishing anything with extra keys throws.
 */
export const StreamNoticeSchema = z.strictObject({
  streamId: z.string().min(1).max(200),
  seq: z.number().int().positive(),
  type: z.string().min(1).max(100),
  occurredAt: IsoSchema,
});
export type StreamNotice = z.infer<typeof StreamNoticeSchema>;

export type StreamListener = (notice: StreamNotice) => void;

export interface EventBus {
  publish(notice: StreamNotice): void;
  /** Returns the unsubscribe function. */
  subscribe(listener: StreamListener): () => void;
  subscriberCount(): number;
}

export const createEventBus = (): EventBus => {
  const listeners = new Set<StreamListener>();
  return {
    publish: (notice) => {
      const parsed = StreamNoticeSchema.parse(notice);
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
  };
};

/** Bridge for PostgresEventStore's onAppended: publish every committed event. */
export const publishAppended =
  (bus: EventBus) =>
  (appended: readonly AppendedEvent[]): void => {
    for (const a of appended) {
      bus.publish({ streamId: a.streamId, seq: a.seq, type: a.type, occurredAt: a.occurredAt });
    }
  };
