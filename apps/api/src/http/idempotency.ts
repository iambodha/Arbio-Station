import { IdempotencyKeySchema, idempotencyOf, type OperationDef } from '@arbio-station/contracts';
import type { Request, RequestHandler } from 'express';
import { ProblemError } from '../errors.js';
import { headerOf } from './request.js';

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_REPLAYED_HEADER = 'Idempotency-Replayed';

/**
 * ADR 0005: every non-GET operation needs a key, except the contract's explicit allow-list
 * (IDEMPOTENCY_EXEMPTIONS, keyed by operationId). The contract decides; nothing is re-derived here.
 */
export const requiresIdempotencyKey = (operation: OperationDef): boolean =>
  idempotencyOf(operation) === 'required';

/** The request's Idempotency-Key, or undefined when absent (400 when present but malformed). */
export const idempotencyKeyOf = (req: Request): string | undefined => {
  const raw = headerOf(req, IDEMPOTENCY_KEY_HEADER);
  if (raw === undefined) return undefined;
  const parsed = IdempotencyKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ProblemError(
      'idempotency_key_required',
      400,
      'Idempotency-Key must be 8-128 characters of [A-Za-z0-9_.:-]',
    );
  }
  return parsed.data;
};

/** The key of a mutation; 400 idempotency_key_required when it is missing. */
export const requireIdempotencyKeyOf = (req: Request): string => {
  const key = idempotencyKeyOf(req);
  if (key === undefined) {
    throw new ProblemError('idempotency_key_required', 400, 'Idempotency-Key header is required');
  }
  return key;
};

/** Middleware form of requireIdempotencyKeyOf (op() applies it to every mutation already). */
export const requireIdempotencyKey: RequestHandler = (req, _res, next) => {
  requireIdempotencyKeyOf(req);
  next();
};
