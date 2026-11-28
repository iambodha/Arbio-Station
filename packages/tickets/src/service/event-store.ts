import { type DomainError, domainError } from '../domain/errors.js';
import { type CaseEvent, CaseEventSchema } from '../domain/events.js';
import { err, ok, type Result } from '../shared/result.js';

/**
 * Port for storing case event streams. A Postgres implementation appends rows with a
 * unique (case_id, seq) constraint; that is the optimistic concurrency check.
 */
export interface EventStore {
  load(caseId: string): Promise<readonly CaseEvent[]>;
  append(
    caseId: string,
    expectedVersion: number,
    events: readonly CaseEvent[],
  ): Promise<Result<void, DomainError>>;
  caseIds(): Promise<readonly string[]>;
}

export class InMemoryEventStore implements EventStore {
  readonly #streams = new Map<string, CaseEvent[]>();

  async load(caseId: string): Promise<readonly CaseEvent[]> {
    return [...(this.#streams.get(caseId) ?? [])];
  }

  async append(
    caseId: string,
    expectedVersion: number,
    events: readonly CaseEvent[],
  ): Promise<Result<void, DomainError>> {
    const stream = this.#streams.get(caseId) ?? [];
    if (stream.length !== expectedVersion) {
      return err(
        domainError(
          'CONCURRENCY_CONFLICT',
          `Case ${caseId} is at version ${stream.length}, expected ${expectedVersion}`,
        ),
      );
    }
    for (const [i, e] of events.entries()) {
      // Boundary check: whatever is persisted must match the published event contract.
      const parsed = CaseEventSchema.safeParse(e);
      if (!parsed.success || e.caseId !== caseId || e.seq !== expectedVersion + i + 1) {
        return err(domainError('VALIDATION_FAILED', `Invalid event ${e.type} for ${caseId}`));
      }
    }
    this.#streams.set(caseId, [...stream, ...events]);
    return ok(undefined);
  }

  async caseIds(): Promise<readonly string[]> {
    return [...this.#streams.keys()];
  }
}
