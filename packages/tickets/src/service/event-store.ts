import { type DomainError, domainError } from '../domain/errors.js';
import { type CaseEvent, CaseEventSchema } from '../domain/events.js';
import { type LearningEvent, LearningEventSchema } from '../domain/learning.js';
import { err, ok, type Result } from '../shared/result.js';

/** Anything with a 1-based position in its stream. */
export interface StoredEvent {
  readonly seq: number;
}

/**
 * Port for storing event streams (FROZEN after step 0). A Postgres implementation appends rows
 * with a unique (stream_id, seq) constraint; that is the optimistic concurrency check.
 * Ticket streams hold CaseEvents; the "policy" stream holds LearningEvents.
 */
export interface EventStore<E extends StoredEvent = CaseEvent> {
  load(streamId: string): Promise<readonly E[]>;
  append(
    streamId: string,
    expectedVersion: number,
    events: readonly E[],
  ): Promise<Result<void, DomainError>>;
  streamIds(): Promise<readonly string[]>;
}

class MemoryStore<E extends StoredEvent> implements EventStore<E> {
  readonly #streams = new Map<string, E[]>();

  constructor(
    private readonly isValid: (e: E) => boolean,
    private readonly streamOf: (e: E) => string,
  ) {}

  async load(streamId: string): Promise<readonly E[]> {
    return [...(this.#streams.get(streamId) ?? [])];
  }

  async append(
    streamId: string,
    expectedVersion: number,
    events: readonly E[],
  ): Promise<Result<void, DomainError>> {
    const stream = this.#streams.get(streamId) ?? [];
    if (stream.length !== expectedVersion) {
      return err(
        domainError(
          'CONCURRENCY_CONFLICT',
          `Stream ${streamId} is at version ${stream.length}, expected ${expectedVersion}`,
        ),
      );
    }
    for (const [i, e] of events.entries()) {
      // Boundary check: whatever is persisted must match the published event contract.
      if (!this.isValid(e) || this.streamOf(e) !== streamId || e.seq !== expectedVersion + i + 1) {
        return err(domainError('VALIDATION_FAILED', `Invalid event for ${streamId}`));
      }
    }
    this.#streams.set(streamId, [...stream, ...events]);
    return ok(undefined);
  }

  async streamIds(): Promise<readonly string[]> {
    return [...this.#streams.keys()];
  }
}

/** In-memory store for ticket streams (CaseEvent). */
export class InMemoryEventStore extends MemoryStore<CaseEvent> {
  constructor() {
    super(
      (e) => CaseEventSchema.safeParse(e).success,
      (e) => e.caseId,
    );
  }
}

/** In-memory store for the learning ("policy") stream. */
export class InMemoryLearningStore extends MemoryStore<LearningEvent> {
  constructor() {
    super(
      (e) => LearningEventSchema.safeParse(e).success,
      (e) => e.streamId,
    );
  }
}
