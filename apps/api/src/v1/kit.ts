import { type OperationDef, operationById } from '@arbio-station/contracts';
import type { Handler, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../context.js';
import { problemResponse } from '../errors.js';

/** Hono environment of /v1 routes: AppEnv plus the contract operation of the request. */
export interface V1Env extends AppEnv {
  Variables: AppEnv['Variables'] & {
    /** Set by op(): the OpenAPI operation (audience, scopes, idempotency, ...) being served. */
    operation: OperationDef;
  };
}

/**
 * First middleware of every v1 route: binds the request to its contract operation
 * (docs/api/openapi.yaml). Authorization, idempotency, audit and logging read
 * c.var.operation instead of re-declaring scopes per route. Throws at startup for an
 * operationId that is not in the contract.
 */
export const op = (operationId: string): MiddlewareHandler<V1Env> => {
  const operation = operationById(operationId);
  return async (c, next) => {
    c.set('operation', operation);
    await next();
  };
};

/** Placeholder handler: 501 problem+json naming the operation. Replace per route when implemented. */
export const notImplemented: Handler<V1Env> = (c) => {
  const { operationId } = c.get('operation');
  return problemResponse(c, 'not_implemented', {
    status: 501,
    detail: `${operationId} is part of the v1 contract but not implemented yet`,
    operationId,
  });
};
