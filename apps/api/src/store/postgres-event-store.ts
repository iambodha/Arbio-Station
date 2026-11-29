import {
  actorTypeOf,
  type CaseEvent,
  CaseEventSchema,
  type Clock,
  type DomainError,
  type DomainEvent,
  DomainEventSchema,
  domainError,
  type EventStore,
  err,
  type LearningEvent,
  LearningEventSchema,
  ok,
  POLICY_STREAM_ID,
  type Result,
  STATION_STREAM_ID,
  type StationEvent,
  StationEventSchema,
  streamIdOf,
  systemClock,
} from '@arbio-station/tickets';
import { asc, desc, eq, gt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import { events } from '../db/schema.js';
import { chainHash, GENESIS_HASH } from './canonical-json.js';

/** Advisory lock key that serialises every append (one global hash chain). "ARBI". */
export const CHAIN_LOCK_KEY = 0x41524249;

/** What subscribers (e.g. GET /stream) learn about an appended event: no payload. */
export interface AppendedEvent {
  readonly position: number;
  readonly streamId: string;
  readonly seq: number;
  readonly type: string;
  readonly occurredAt: string;
}

export interface PositionedEvent<E extends DomainEvent = DomainEvent> {
  readonly position: number;
  readonly event: E;
  readonly recordedAt: Date;
}

export interface PostgresEventStoreOptions {
  /** Sets recorded_at. Default: system clock. */
  readonly clock?: Clock;
  /** Called after a successful commit, e.g. `(es) => es.forEach(bus.publish)`. Must not throw. */
  readonly onAppended?: (appended: readonly AppendedEvent[]) => void;
}

/** A stored row no longer matches the event contract (corruption or a schema change). */
export class EventStoreCorruptionError extends Error {
  constructor(
    readonly streamId: string,
    readonly position: number,
  ) {
    super(`Stored event at position ${position} (stream ${streamId}) fails validation`);
    this.name = 'EventStoreCorruptionError';
  }
}

interface StreamView<E extends DomainEvent> {
  /** Validates and returns the event, or null when it is not an E. */
  readonly parse: (value: unknown) => E | null;
  /** Which stream ids this view reads and writes. */
  readonly owns: (streamId: string) => boolean;
}

const UNIQUE_VIOLATION = '23505';

const pgErrorCode = (error: unknown): string | undefined => {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
};

const conflict = (streamId: string, actual: number, expected: number): DomainError =>
  domainError(
    'CONCURRENCY_CONFLICT',
    `Stream ${streamId} is at version ${actual}, expected ${expected}`,
  );

/**
 * Postgres implementation of the frozen EventStore port (works on PGlite and postgres.js).
 *
 * - Validation: every event is parsed with the view's Zod schema on append and on load.
 * - Optimistic concurrency: expectedVersion must equal the stream's current version;
 *   unique(stream_id, seq) is the backstop → CONCURRENCY_CONFLICT.
 * - Hash chain: one global chain ordered by position. Appends take
 *   pg_advisory_xact_lock(CHAIN_LOCK_KEY), read the head hash and insert
 *   hash = sha256(prev_hash + canonicalJson(event)) in the same transaction.
 */
export class PostgresEventStore<E extends DomainEvent = DomainEvent> implements EventStore<E> {
  readonly #db: Db;
  readonly #view: StreamView<E>;
  readonly #clock: Clock;
  readonly #onAppended: ((appended: readonly AppendedEvent[]) => void) | undefined;

  constructor(db: Db, view: StreamView<E>, options: PostgresEventStoreOptions = {}) {
    this.#db = db;
    this.#view = view;
    this.#clock = options.clock ?? systemClock;
    this.#onAppended = options.onAppended;
  }

  async load(streamId: string): Promise<readonly E[]> {
    if (!this.#view.owns(streamId)) return [];
    const rows = await this.#db
      .select({ position: events.position, payload: events.payload })
      .from(events)
      .where(eq(events.streamId, streamId))
      .orderBy(asc(events.seq));
    return rows.map((r) => {
      const parsed = this.#view.parse(r.payload);
      if (!parsed) throw new EventStoreCorruptionError(streamId, r.position);
      return parsed;
    });
  }

  async append(
    streamId: string,
    expectedVersion: number,
    toAppend: readonly E[],
  ): Promise<Result<void, DomainError>> {
    if (!this.#view.owns(streamId)) {
      return err(domainError('VALIDATION_FAILED', `Stream ${streamId} is not writable here`));
    }
    const parsed: E[] = [];
    for (const [i, e] of toAppend.entries()) {
      const p = this.#view.parse(e);
      if (!p || streamIdOf(p) !== streamId || p.seq !== expectedVersion + i + 1) {
        return err(domainError('VALIDATION_FAILED', `Invalid event for ${streamId}`));
      }
      parsed.push(p);
    }

    let outcome: Result<readonly AppendedEvent[], DomainError>;
    try {
      outcome = await this.#db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(CHAIN_LOCK_KEY))})`);
        const [last] = await tx
          .select({ seq: events.seq })
          .from(events)
          .where(eq(events.streamId, streamId))
          .orderBy(desc(events.seq))
          .limit(1);
        const version = last ? Number(last.seq) : 0;
        if (version !== expectedVersion) return err(conflict(streamId, version, expectedVersion));
        if (parsed.length === 0) return ok([]);

        const [head] = await tx
          .select({ hash: events.hash })
          .from(events)
          .orderBy(desc(events.position))
          .limit(1);
        let prev = head?.hash ?? GENESIS_HASH;
        const recordedAt = this.#clock.now();
        const rows = parsed.map((e) => {
          const hash = chainHash(prev, e);
          const row = {
            streamId,
            seq: e.seq,
            type: e.type,
            payload: e,
            actorType: actorTypeOf(e.source),
            actorId: e.actorId,
            sessionId: e.sessionId,
            mfaVerified: e.mfaVerified,
            approvedBy: e.approvedBy,
            occurredAt: new Date(e.occurredAt),
            recordedAt,
            prevHash: prev,
            hash,
          };
          prev = hash;
          return row;
        });
        const inserted = await tx
          .insert(events)
          .values(rows)
          .returning({ position: events.position, seq: events.seq });
        const positionBySeq = new Map(inserted.map((r) => [r.seq, r.position]));
        return ok(
          parsed.map((e) => ({
            position: positionBySeq.get(e.seq) ?? 0,
            streamId,
            seq: e.seq,
            type: e.type,
            occurredAt: e.occurredAt,
          })),
        );
      });
    } catch (error) {
      if (pgErrorCode(error) === UNIQUE_VIOLATION) {
        return err(
          domainError('CONCURRENCY_CONFLICT', `Stream ${streamId} was appended concurrently`),
        );
      }
      throw error;
    }
    if (!outcome.ok) return outcome;
    if (outcome.value.length > 0) this.#onAppended?.(outcome.value);
    return ok(undefined);
  }

  async streamIds(): Promise<readonly string[]> {
    const rows = await this.#db
      .selectDistinct({ streamId: events.streamId })
      .from(events)
      .orderBy(asc(events.streamId));
    return rows.map((r) => r.streamId).filter((id) => this.#view.owns(id));
  }

  /**
   * Every stream of this view in one query: the same streams, order and events as
   * `streamIds()` followed by `load(id)` for each, without one round trip per stream.
   */
  async loadAll(): Promise<ReadonlyMap<string, readonly E[]>> {
    const rows = await this.#db
      .select({ position: events.position, streamId: events.streamId, payload: events.payload })
      .from(events)
      .orderBy(asc(events.streamId), asc(events.seq));
    const out = new Map<string, E[]>();
    for (const r of rows) {
      if (!this.#view.owns(r.streamId)) continue;
      const parsed = this.#view.parse(r.payload);
      if (!parsed) throw new EventStoreCorruptionError(r.streamId, r.position);
      const stream = out.get(r.streamId);
      if (stream) stream.push(parsed);
      else out.set(r.streamId, [parsed]);
    }
    return out;
  }

  /** Events of this view in global order after `afterPosition` (for projectors). */
  async readAll(
    options: { readonly afterPosition?: number; readonly limit?: number } = {},
  ): Promise<readonly PositionedEvent<E>[]> {
    const rows = await this.#db
      .select({
        position: events.position,
        streamId: events.streamId,
        payload: events.payload,
        recordedAt: events.recordedAt,
      })
      .from(events)
      .where(gt(events.position, options.afterPosition ?? 0))
      .orderBy(asc(events.position))
      .limit(options.limit ?? 1000);
    const out: PositionedEvent<E>[] = [];
    for (const r of rows) {
      if (!this.#view.owns(r.streamId)) continue;
      const parsed = this.#view.parse(r.payload);
      if (!parsed) throw new EventStoreCorruptionError(r.streamId, r.position);
      out.push({ position: r.position, event: parsed, recordedAt: r.recordedAt });
    }
    return out;
  }
}

const parseWith =
  <E extends DomainEvent>(schema: z.ZodType<E>) =>
  (value: unknown): E | null => {
    const r = schema.safeParse(value);
    return r.success ? r.data : null;
  };

/** Every stream (ticket streams + the policy stream), validated with DomainEventSchema. */
export const createDomainEventStore = (
  db: Db,
  options?: PostgresEventStoreOptions,
): PostgresEventStore<DomainEvent> =>
  new PostgresEventStore<DomainEvent>(
    db,
    { parse: parseWith<DomainEvent>(DomainEventSchema), owns: () => true },
    options,
  );

/** Typed view for ticket streams (CaseEvent); never touches the policy stream. */
export const createCaseEventStore = (
  db: Db,
  options?: PostgresEventStoreOptions,
): PostgresEventStore<CaseEvent> =>
  new PostgresEventStore<CaseEvent>(
    db,
    {
      parse: parseWith<CaseEvent>(CaseEventSchema),
      owns: (id) => id !== POLICY_STREAM_ID && id !== STATION_STREAM_ID,
    },
    options,
  );

/** Typed view for the learning stream ("policy", LearningEvent). */
export const createLearningEventStore = (
  db: Db,
  options?: PostgresEventStoreOptions,
): PostgresEventStore<LearningEvent> =>
  new PostgresEventStore<LearningEvent>(
    db,
    {
      parse: parseWith<LearningEvent>(LearningEventSchema),
      owns: (id) => id === POLICY_STREAM_ID,
    },
    options,
  );

/** Typed view for the station stream ("station", StationEvent). */
export const createStationEventStore = (
  db: Db,
  options?: PostgresEventStoreOptions,
): PostgresEventStore<StationEvent> =>
  new PostgresEventStore<StationEvent>(
    db,
    {
      parse: parseWith<StationEvent>(StationEventSchema),
      owns: (id) => id === STATION_STREAM_ID,
    },
    options,
  );
