import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `guest` module (x-module: guest in docs/api/openapi.yaml).
 * Owner: W6 guest portal (server-side guest projections). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const guestRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.get('/guest/stay', op('getGuestStay'), notImplemented);
  r.get('/guest/cases', op('listGuestCases'), notImplemented);
  r.get('/guest/cases/:caseId', op('getGuestCase'), notImplemented);
  r.post('/guest/cases/:caseId/replies', op('replyToGuestCase'), notImplemented);
  r.get('/guest/requests', op('listGuestRequests'), notImplemented);
  r.post('/guest/requests', op('createGuestRequest'), notImplemented);
  r.post('/guest/requests/:requestId/cancel', op('cancelGuestRequest'), notImplemented);
  r.get('/guest/notifications', op('listGuestNotifications'), notImplemented);
  r.post(
    '/guest/notifications/:notificationId/read',
    op('markGuestNotificationRead'),
    notImplemented,
  );
  r.post('/guest/backup-code', op('revealBackupCode'), notImplemented);
  r.get('/guest/events', op('streamGuestEvents'), notImplemented);
  return r;
};
