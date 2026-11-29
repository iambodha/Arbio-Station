import { type OperationDef, operationById } from '@arbio-station/contracts';
import { type RequestHandler, type Response, Router } from 'express';
import { problemResponse } from '../errors.js';
import { requireIdempotencyKeyOf, requiresIdempotencyKey } from '../http/idempotency.js';

/** A module router: paths are case-sensitive and strict about trailing slashes (as in the spec). */
export const v1Router = (): Router => Router({ caseSensitive: true, strict: true });

/**
 * First middleware of every v1 route: binds the request to its contract operation
 * (docs/api/openapi.yaml) as res.locals.operation, then runs the single authorization hook
 * (authorize(operation), v1/authorize.ts: audience + x-required-scopes → res.locals.principal,
 * and res.locals.staffActor / guestActor) and requires an Idempotency-Key on mutations
 * (ADR 0005) with its semantics: reserve (tenant + principal + operation + key → request hash),
 * replay the stored response, 422 idempotency_key_reused / 409 idempotency_in_progress
 * (http/idempotency-store.ts). Handlers read the operation instead of re-declaring scopes.
 * Throws at startup for an operationId that is not in the contract.
 */
export const op = (operationId: string): RequestHandler => {
  const operation = operationById(operationId);
  return async (req, res, next) => {
    res.locals.operation = operation;
    const authorize = res.locals.authorizer;
    // Fail closed: an op() outside createV1Router has nobody to admit the caller.
    if (!authorize) throw new Error(`op(${operationId}) is mounted outside createV1Router`);
    res.locals.principal = await authorize(operation, req, res);
    if (requiresIdempotencyKey(operation)) {
      const key = requireIdempotencyKeyOf(req);
      const idempotency = res.locals.idempotency;
      if (!idempotency) throw new Error(`op(${operationId}): no idempotency store installed`);
      // A replay was answered from the stored response: the handler does not run again.
      if ((await idempotency.begin(operation, key, req, res)) === 'replayed') return;
    }
    next();
  };
};

/** The contract operation of a /v1 request (set by op()). */
export const operationOf = (res: Response): OperationDef => {
  const operation = res.locals.operation;
  if (!operation) throw new Error('operationOf: the route has no op()');
  return operation;
};

/** Placeholder handler: 501 problem+json naming the operation. Replace per route when implemented. */
export const notImplemented: RequestHandler = (req, res) => {
  const { operationId } = operationOf(res);
  problemResponse(req, res, 'not_implemented', {
    status: 501,
    detail: `${operationId} is part of the v1 contract but not implemented yet`,
    operationId,
  });
};
