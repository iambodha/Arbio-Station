import {
  type ChangeNoticeFrame,
  ChangeNoticeFrameSchema,
  type DomainEvent,
  type DomainEventFrame,
  DomainEventFrameSchema,
  eventEnvelope,
  eventMetadata,
  type TenantId,
} from '@arbio-station/contracts';

/**
 * In-process fan-out of committed case events (live part of the case stream and the staff
 * firehose). Replay of the case stream reads case_history, so a missed live frame is recovered
 * on reconnect. The firehose replays from a bounded in-memory ring only (ids only, cache
 * invalidation): after a restart its old cursors are unknown and the client starts live.
 * TODO(W1 event store / outbox): multi-process fan-out (LISTEN/NOTIFY) instead of this hub.
 */
export interface CaseEventHub {
  publish(tenantId: TenantId, caseId: string, events: readonly DomainEvent[]): void;
  subscribeCase(
    tenantId: TenantId,
    caseId: string,
    listener: (frame: DomainEventFrame) => void,
  ): () => void;
  /** Firehose frames after `cursor` (all buffered ones when the cursor is unknown). */
  notices(tenantId: TenantId, cursor: string | undefined): ChangeNoticeFrame[];
  subscribeNotices(tenantId: TenantId, listener: (frame: ChangeNoticeFrame) => void): () => void;
}

/** Case stream cursor = the event's seq in its case (monotonic per case). */
export const caseFrameOf = (event: DomainEvent): DomainEventFrame =>
  DomainEventFrameSchema.parse({
    ...eventEnvelope(String(event.seq), event.type),
    occurredAt: event.occurredAt,
    data: event,
  });

const idOf = (data: Record<string, unknown>, key: string): string | null =>
  typeof data[key] === 'string' ? (data[key] as string) : null;

export const createCaseEventHub = (options: { readonly ringSize?: number } = {}): CaseEventHub => {
  const ringSize = options.ringSize ?? 1000;
  const epoch = Date.now().toString(36);
  let counter = 0;
  const ring: { tenantId: TenantId; frame: ChangeNoticeFrame }[] = [];
  const caseListeners = new Set<{
    tenantId: TenantId;
    caseId: string;
    fn: (f: DomainEventFrame) => void;
  }>();
  const noticeListeners = new Set<{ tenantId: TenantId; fn: (f: ChangeNoticeFrame) => void }>();
  const safely = <F>(fn: (f: F) => void, frame: F) => {
    try {
      fn(frame);
    } catch {
      // One broken stream must not stop the others.
    }
  };
  return {
    publish(tenantId, caseId, events) {
      for (const event of events) {
        const frame = caseFrameOf(event);
        for (const l of caseListeners) {
          if (l.tenantId === tenantId && l.caseId === caseId) safely(l.fn, frame);
        }
        const data = event.data as Record<string, unknown>;
        const meta = eventMetadata(event.type);
        const notice = ChangeNoticeFrameSchema.parse({
          id: `chg.${epoch}.${++counter}`,
          eventId: `chg.${epoch}.${counter}`,
          type: 'change',
          ...meta,
          occurredAt: event.occurredAt,
          data: {
            eventId: event.id,
            eventType: event.type,
            ...meta,
            streamId: event.streamId,
            caseId,
            conversationId: idOf(data, 'conversationId'),
            incidentId: idOf(data, 'incidentId'),
          },
        });
        ring.push({ tenantId, frame: notice });
        if (ring.length > ringSize) ring.shift();
        for (const l of noticeListeners) if (l.tenantId === tenantId) safely(l.fn, notice);
      }
    },
    subscribeCase(tenantId, caseId, fn) {
      const entry = { tenantId, caseId, fn };
      caseListeners.add(entry);
      return () => caseListeners.delete(entry);
    },
    notices(tenantId, cursor) {
      const mine = ring.filter((r) => r.tenantId === tenantId).map((r) => r.frame);
      if (!cursor) return [];
      const at = mine.findIndex((f) => f.id === cursor);
      return at === -1 ? mine : mine.slice(at + 1);
    },
    subscribeNotices(tenantId, fn) {
      const entry = { tenantId, fn };
      noticeListeners.add(entry);
      return () => noticeListeners.delete(entry);
    },
  };
};
