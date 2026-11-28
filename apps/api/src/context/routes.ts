import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `context` module (x-module: context in docs/api/openapi.yaml).
 * Owner: W1 evidence (sources, provenance, relational reads). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const contextRoutes = (_deps: AppDeps): Router => {
  const r = v1Router();
  r.get('/sources/:sourceId', op('getSource'), notImplemented);
  r.get('/cases/:caseId/evidence', op('listCaseEvidence'), notImplemented);
  r.get('/properties', op('listProperties'), notImplemented);
  r.get('/properties/:propertyId', op('getProperty'), notImplemented);
  r.get('/properties/:propertyId/occupancy', op('getPropertyOccupancy'), notImplemented);
  r.get('/units/:unitId', op('getUnit'), notImplemented);
  r.get('/reservations', op('listReservations'), notImplemented);
  r.get('/reservations/:reservationId', op('getReservation'), notImplemented);
  return r;
};
