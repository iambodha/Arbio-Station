import { createHash } from 'node:crypto';
import type { OperationDef, TenantId } from '@arbio-station/contracts';
import { and, eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import type { Db } from '../db/client.js';
import { ProblemError } from '../errors.js';
import { canonicalJson } from '../store/canonical-json.js';
import type { Principal } from '../v1/authorize.js';
import { rawBodyOf } from './body.js';
import { IDEMPOTENCY_REPLAYED_HEADER } from './idempotency.js';
import { idempotencyKeys } from './idempotency-schema.js';
import { headerOf } from './request.js';

/** Keys are kept at least this long (the contract: ≥ 24 h). */
export const IDEMPOTENCY_RETENTION_MS = 24 * 60 * 60 * 1000;
/** A reservation still in progress after this long was abandoned (crash): it may be taken over. */
export const IDEMPOTENCY_STALE_MS = 60_000;
/** Response headers replayed with the stored body. */
const REPLAYED_HEADERS = ['etag', 'location'] as const;

export interface IdempotencyScope {
  readonly tenantId: TenantId;
  readonly principal: string;
  readonly operationId: string;
  readonly key: string;
}

export interface StoredResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export type Reservation =
  | { readonly kind: 'reserved' }
  | { readonly kind: 'replay'; readonly response: StoredResponse }
  | { readonly kind: 'reused' }
  | { readonly kind: 'in_progress' };

export interface IdempotencyStore {
  /** Atomically reserves the key for this request, or says why not (replay / reused / running). */
  reserve(scope: IdempotencyScope, requestHash: string, now: Date): Promise<Reservation>;
  complete(scope: IdempotencyScope, response: StoredResponse): Promise<void>;
  /** Drops a reservation whose request did not succeed (the key may be retried). */
  release(scope: IdempotencyScope): Promise<void>;
}

const where = (s: IdempotencyScope) =>
  and(
    eq(idempotencyKeys.tenantId, s.tenantId),
    eq(idempotencyKeys.principal, s.principal),
    eq(idempotencyKeys.operationId, s.operationId),
    eq(idempotencyKeys.key, s.key),
  );

/** The idempotency_keys table (atomic INSERT … ON CONFLICT DO NOTHING reservation). */
export const createPostgresIdempotencyStore = (db: Db): IdempotencyStore => ({
  async reserve(scope, requestHash, now) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const inserted = await db
        .insert(idempotencyKeys)
        .values({
          ...scope,
          requestHash,
          state: 'in_progress',
          createdAt: now,
          expiresAt: new Date(now.getTime() + IDEMPOTENCY_RETENTION_MS),
        })
        .onConflictDoNothing()
        .returning({ key: idempotencyKeys.key });
      if (inserted.length > 0) return { kind: 'reserved' };
      const [row] = await db.select().from(idempotencyKeys).where(where(scope)).limit(1);
      if (!row) continue;
      const expired = row.expiresAt.getTime() <= now.getTime();
      const abandoned =
        row.state === 'in_progress' &&
        row.createdAt.getTime() <= now.getTime() - IDEMPOTENCY_STALE_MS;
      if (expired || abandoned) {
        await db
          .delete(idempotencyKeys)
          .where(and(where(scope), eq(idempotencyKeys.createdAt, row.createdAt)));
        continue;
      }
      if (row.requestHash !== requestHash) return { kind: 'reused' };
      if (row.state === 'in_progress' || row.status === null) return { kind: 'in_progress' };
      return {
        kind: 'replay',
        response: { status: row.status, headers: row.headers ?? {}, body: row.body ?? null },
      };
    }
    return { kind: 'in_progress' };
  },
  async complete(scope, response) {
    await db
      .update(idempotencyKeys)
      .set({
        state: 'completed',
        status: response.status,
        headers: response.headers,
        body: response.body,
      })
      .where(where(scope));
  },
  async release(scope) {
    await db.delete(idempotencyKeys).where(where(scope));
  },
});

/** `<kind>:<id>` of the caller: keys of different callers never meet. */
export const principalKeyOf = (p: Principal): string => {
  switch (p.kind) {
    case 'staff':
      return `staff:${p.actor.staffId}`;
    case 'guest':
      return `guest:${p.actor.reservationId}:${p.actor.sessionId}`;
    case 'service':
      return `service:${p.clientId}`;
    case 'anonymous':
      return 'anonymous';
  }
};

/** A 202 TurnAck with `processing: 'failed'` is durably stored, not finalized: retries must re-run. */
const isFailedProcessing = (statusCode: number, body: unknown): boolean => {
  if (statusCode !== 202 || !body || typeof body !== 'object') return false;
  const record = body as { processing?: unknown; ack?: unknown };
  if (record.processing === 'failed') return true;
  if (
    record.ack &&
    typeof record.ack === 'object' &&
    (record.ack as { processing?: unknown }).processing === 'failed'
  ) {
    return true;
  }
  return false;
};
export const requestHashOf = (req: Request): string => {
  const text = rawBodyOf(req);
  let body: unknown = text === '' ? null : text;
  try {
    if (text.trim() !== '') body = JSON.parse(text) as unknown;
  } catch {
    // Not JSON: the raw text is the body.
  }
  return createHash('sha256')
    .update(
      canonicalJson({
        method: req.method,
        url: req.originalUrl,
        ifMatch: headerOf(req, 'if-match') ?? null,
        body,
      }),
    )
    .digest('hex');
};

export interface Idempotency {
  /**
   * Runs before the handler of a mutation (op()): 'replayed' when the stored response was sent
   * (Idempotency-Replayed: true); 'proceed' when the key is reserved for this request — its
   * 2xx JSON response is stored before it is sent, any other outcome releases the key.
   * Throws 422 idempotency_key_reused (same key, different request) or 409
   * idempotency_in_progress (the first request is still running).
   */
  begin(
    operation: OperationDef,
    key: string,
    req: Request,
    res: Response,
  ): Promise<'replayed' | 'proceed'>;
}

export const createIdempotency = (deps: {
  readonly store: IdempotencyStore;
  readonly now: () => Date;
  /** The tenant of the caller (from the credential). */
  readonly tenantOf: (principal: Principal) => TenantId;
}): Idempotency => ({
  async begin(operation, key, req, res) {
    const principal = res.locals.principal;
    if (!principal) throw new Error('idempotency: the route admitted no principal');
    const scope: IdempotencyScope = {
      tenantId: deps.tenantOf(principal),
      principal: principalKeyOf(principal),
      operationId: operation.operationId,
      key,
    };
    const reservation = await deps.store.reserve(scope, requestHashOf(req), deps.now());
    switch (reservation.kind) {
      case 'reused':
        throw new ProblemError(
          'idempotency_key_reused',
          422,
          'This Idempotency-Key was already used for a different request',
        );
      case 'in_progress':
        throw new ProblemError(
          'idempotency_in_progress',
          409,
          'A request with this Idempotency-Key is still being processed',
        );
      case 'replay': {
        const { status, headers, body } = reservation.response;
        for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
        res.setHeader(IDEMPOTENCY_REPLAYED_HEADER, 'true');
        if (body === null) res.status(status).end();
        else res.status(status).json(body);
        return 'replayed';
      }
      case 'reserved':
        break;
    }
    let settled = false;
    const json = res.json.bind(res);
    const send = res.send.bind(res);
    // problem+json errors are written with res.send: release the key before the client sees it.
    res.send = ((body?: unknown) => {
      if (settled) return send(body);
      settled = true;
      void deps.store
        .release(scope)
        .catch(() => undefined)
        .then(() => send(body));
      return res;
    }) as Response['send'];
    res.json = ((body: unknown) => {
      if (settled) return json(body);
      settled = true;
      const ok =
        res.statusCode >= 200 && res.statusCode < 300 && !isFailedProcessing(res.statusCode, body);
      const headers: Record<string, string> = {};
      for (const name of REPLAYED_HEADERS) {
        const value = res.getHeader(name);
        if (typeof value === 'string') headers[name] = value;
      }
      const persisted = ok
        ? deps.store.complete(scope, { status: res.statusCode, headers, body: body ?? null })
        : deps.store.release(scope);
      // Stored before the client sees it, so a retry after this response replays it.
      void persisted.catch(() => undefined).then(() => json(body));
      return res;
    }) as Response['json'];
    // Anything that never reached res.json (errors written otherwise, aborted requests).
    res.on('close', () => {
      if (settled) return;
      settled = true;
      void deps.store.release(scope).catch(() => undefined);
    });
    return 'proceed';
  },
});
