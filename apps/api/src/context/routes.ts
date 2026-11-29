import { EvidenceSourceSchema } from '@arbio-station/contracts';
import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { contractOf, route } from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { ProblemError } from '../errors.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';
import { EvidenceServiceError } from './errors.js';

const STATUS = { not_found: 404, forbidden: 403, insufficient_scope: 403 } as const;

/**
 * v1 routes of the `context` module (x-module: context in docs/api/openapi.yaml).
 * Owner: W1 evidence (sources, provenance, relational reads). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const contextRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  r.get(
    '/sources/:sourceId',
    op('getSource'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      try {
        // Visibility (D-011) is applied by the service; invisible and unknown both 404.
        return contractOf(
          EvidenceSourceSchema,
          await ops.contextService.getSource(ctx, String(req.params.sourceId)),
        );
      } catch (error) {
        if (error instanceof EvidenceServiceError) {
          const status = STATUS[error.type as keyof typeof STATUS];
          if (status) throw new ProblemError(error.type, status, error.message);
        }
        throw error;
      }
    }),
  );
  r.get('/cases/:caseId/evidence', op('listCaseEvidence'), notImplemented);
  r.get('/properties', op('listProperties'), notImplemented);
  r.get('/properties/:propertyId', op('getProperty'), notImplemented);
  r.get('/properties/:propertyId/occupancy', op('getPropertyOccupancy'), notImplemented);
  r.get('/units/:unitId', op('getUnit'), notImplemented);
  r.get('/reservations', op('listReservations'), notImplemented);
  r.get('/reservations/:reservationId', op('getReservation'), notImplemented);
  return r;
};
