import {
  DeviceEventIntakeSchema,
  ExternalEventIntakeSchema,
  InboundMessageIntakeSchema,
  PmsEventIntakeSchema,
  ProviderCallbackIntakeSchema,
} from '@arbio-station/contracts';
import type { Router } from 'express';
import type { z } from 'zod';
import type { AppDeps } from '../app.js';
import { ProblemError } from '../errors.js';
import { handle, parseBody, requireIdempotencyKeyOf } from '../http/index.js';
import { executionOf } from '../jobs/runtime.js';
import { op, v1Router } from '../v1/kit.js';

export const intakeRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const runtime = executionOf(deps);
  const ingest = (kind: string, schema: z.ZodType) =>
    handle(async (req, res) => {
      const principal = res.locals.principal;
      if (principal?.kind !== 'service')
        throw new ProblemError('unauthenticated', 401, 'Intake credential required');
      const client = runtime.clients.find(
        (c) => c.keyId === req.get('X-Arbio-Key-Id') && c.clientId === principal.clientId,
      );
      if (!client) throw new ProblemError('signature_invalid', 401, 'Unknown intake client');
      const payload = parseBody(req, schema) as Record<string, unknown>;
      if (
        (payload.eventId ?? payload.messageId ?? payload.callbackId) !==
        requireIdempotencyKeyOf(req)
      )
        throw new ProblemError(
          'idempotency_key_reused',
          409,
          'Idempotency-Key must equal source event id',
        );
      return runtime.intake.accept({ tenantId: client.tenantId }, client.clientId, kind, payload);
    }, 202);
  r.post(
    '/intake/external-events',
    op('ingestExternalEvent'),
    ingest('external', ExternalEventIntakeSchema),
  );
  r.post(
    '/intake/device-events',
    op('ingestDeviceEvent'),
    ingest('device', DeviceEventIntakeSchema),
  );
  r.post('/intake/pms-events', op('ingestPmsEvent'), ingest('pms', PmsEventIntakeSchema));
  r.post(
    '/intake/messages',
    op('ingestInboundMessage'),
    ingest('message', InboundMessageIntakeSchema),
  );
  r.post(
    '/intake/provider-callbacks',
    op('ingestProviderCallback'),
    ingest('provider_callback', ProviderCallbackIntakeSchema),
  );
  return r;
};
