import { actorTypeOf, DomainEventSchema, streamIdOf } from '@arbio-station/tickets';
import { asc, count, desc, gt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { events } from '../db/schema.js';
import { chainHash, GENESIS_HASH } from './canonical-json.js';

export interface ChainHead {
  readonly position: number;
  readonly hash: string;
  readonly count: number;
}

export type ChainBreakReason =
  /** prev_hash does not point at the previous row: a row was deleted, inserted or reordered. */
  | 'prev_hash_mismatch'
  /** Recomputed sha256(prev_hash + canonicalJson(payload)) differs: payload or hash edited. */
  | 'hash_mismatch'
  /** A queryable column (stream_id, seq, type, actor_*, …) no longer matches the payload. */
  | 'column_mismatch'
  /** The payload no longer parses as a DomainEvent. */
  | 'invalid_event'
  /** A stream's seq numbers are not 1, 2, 3, … in chain order. */
  | 'seq_gap'
  /** The chain ends somewhere else than the anchor you passed (rows cut off at the end). */
  | 'head_mismatch';

export type ChainVerification =
  | { readonly ok: true; readonly count: number; readonly head: ChainHead | null }
  | {
      readonly ok: false;
      /** Rows verified before the break. */
      readonly count: number;
      /** First position that fails (for head_mismatch: the actual head position, or 0). */
      readonly brokenAt: number;
      readonly reason: ChainBreakReason;
      readonly detail: string;
    };

export interface VerifyChainOptions {
  /**
   * A head recorded earlier (e.g. exported daily). The live chain must contain it at the same
   * position with the same hash. This catches truncation of the newest rows and a full
   * re-chain by someone with write access, which the chain alone cannot detect.
   */
  readonly expectedHead?: { readonly position: number; readonly hash: string };
  readonly batchSize?: number;
}

/** The newest row of the chain, or null when there are no events. */
export const chainHead = async (db: Db): Promise<ChainHead | null> => {
  const [head] = await db
    .select({ position: events.position, hash: events.hash })
    .from(events)
    .orderBy(desc(events.position))
    .limit(1);
  if (!head) return null;
  const [total] = await db.select({ n: count() }).from(events);
  return { position: head.position, hash: head.hash, count: Number(total?.n ?? 0) };
};

const sameInstant = (a: Date, iso: string): boolean => a.getTime() === new Date(iso).getTime();

/**
 * Walks the whole chain in position order and reports the first broken position and why.
 * Read-only; safe to run on a live database.
 */
export const verifyChain = async (
  db: Db,
  options: VerifyChainOptions = {},
): Promise<ChainVerification> => {
  const batchSize = options.batchSize ?? 1000;
  let prev = GENESIS_HASH;
  let lastPosition = 0;
  let verified = 0;
  let anchorSeen = options.expectedHead === undefined;
  const lastSeq = new Map<string, number>();
  const fail = (brokenAt: number, reason: ChainBreakReason, detail: string): ChainVerification => ({
    ok: false,
    count: verified,
    brokenAt,
    reason,
    detail,
  });

  for (;;) {
    const rows = await db
      .select()
      .from(events)
      .where(gt(events.position, lastPosition))
      .orderBy(asc(events.position))
      .limit(batchSize);
    if (rows.length === 0) break;

    for (const row of rows) {
      if (row.prevHash !== prev) {
        return fail(row.position, 'prev_hash_mismatch', 'prev_hash does not match previous row');
      }
      let recomputed: string;
      try {
        recomputed = chainHash(row.prevHash, row.payload);
      } catch {
        return fail(row.position, 'invalid_event', 'payload is not plain JSON');
      }
      if (recomputed !== row.hash) {
        return fail(row.position, 'hash_mismatch', 'stored hash does not match the payload');
      }
      const parsed = DomainEventSchema.safeParse(row.payload);
      if (!parsed.success) {
        return fail(row.position, 'invalid_event', 'payload is not a valid DomainEvent');
      }
      const e = parsed.data;
      const mismatched = [
        streamIdOf(e) !== row.streamId && 'stream_id',
        e.seq !== row.seq && 'seq',
        e.type !== row.type && 'type',
        actorTypeOf(e.source) !== row.actorType && 'actor_type',
        e.actorId !== row.actorId && 'actor_id',
        e.sessionId !== row.sessionId && 'session_id',
        e.mfaVerified !== row.mfaVerified && 'mfa_verified',
        e.approvedBy !== row.approvedBy && 'approved_by',
        !sameInstant(row.occurredAt, e.occurredAt) && 'occurred_at',
      ].filter((c): c is string => typeof c === 'string');
      if (mismatched.length > 0) {
        return fail(row.position, 'column_mismatch', `columns differ: ${mismatched.join(', ')}`);
      }
      const expectedSeq = (lastSeq.get(row.streamId) ?? 0) + 1;
      if (row.seq !== expectedSeq) {
        return fail(row.position, 'seq_gap', `expected seq ${expectedSeq} in ${row.streamId}`);
      }
      lastSeq.set(row.streamId, row.seq);
      if (
        options.expectedHead &&
        row.position === options.expectedHead.position &&
        row.hash === options.expectedHead.hash
      ) {
        anchorSeen = true;
      }
      prev = row.hash;
      lastPosition = row.position;
      verified += 1;
    }
  }

  if (!anchorSeen) {
    return fail(lastPosition, 'head_mismatch', 'the expected head is not part of the chain');
  }
  return {
    ok: true,
    count: verified,
    head: verified === 0 ? null : { position: lastPosition, hash: prev, count: verified },
  };
};
