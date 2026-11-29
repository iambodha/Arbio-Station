import { createHmac } from 'node:crypto';
import type { Clock } from '@arbio-station/tickets';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../context.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { createMemoryReplayCache, requireWebhookSignature } from '../security/hmac.js';
import {
  createStaffAccount,
  type EnrollmentDeps,
  resetStaffAccount,
  StaffCreateSchema,
} from './enrollment.js';

/**
 * The staff CLI talks to the running API (so a PGlite directory is never opened by two
 * processes). Requests are HMAC-signed with a key derived from BETTER_AUTH_SECRET: only someone
 * with the server's environment can create accounts. The response carries the enrolment link,
 * which the CLI prints to the terminal only (never logged by the API).
 */
export const staffAdminSecret = (env: Pick<Env, 'betterAuthSecret'>): string =>
  createHmac('sha256', env.betterAuthSecret).update('arbio-station staff admin v1').digest('hex');

const ResetSchema = z.strictObject({ email: z.email().max(200) });

const signedJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
};

export const staffAdminRoutes = (
  deps: EnrollmentDeps & { readonly clock: Clock },
): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  routes.use(
    '*',
    requireWebhookSignature({
      secret: staffAdminSecret(deps.env),
      clock: deps.clock,
      replayCache: createMemoryReplayCache(deps.clock),
    }),
  );
  routes.post('/create', async (c) => {
    const body = StaffCreateSchema.parse(signedJson(c.get('rawBody')));
    const issued = await createStaffAccount(deps, body);
    return c.json({ url: issued.url, expiresAt: issued.expiresAt.toISOString() }, 201);
  });
  routes.post('/reset', async (c) => {
    const body = ResetSchema.parse(signedJson(c.get('rawBody')));
    const issued = await resetStaffAccount(deps, body.email);
    return c.json({ url: issued.url, expiresAt: issued.expiresAt.toISOString() });
  });
  return routes;
};
