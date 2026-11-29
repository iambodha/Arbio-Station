import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { type Scope, ScopeSchema, TenantIdSchema } from '@arbio-station/contracts';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { ProblemError } from '../errors.js';
import { rawBodyOf } from '../http/body.js';
import type { ServiceVerifier } from '../v1/authorize.js';

export interface IntakeClient {
  keyId: string;
  clientId: string;
  tenantId: string;
  secret: string;
  scopes: Scope[];
}
export const intakeClients = (raw = process.env.ARBIO_INTAKE_CLIENTS ?? '[]'): IntakeClient[] => {
  // Zod's error is deliberately replaced so secret input can never appear in boot logs.
  try {
    const clients = z
      .array(
        z.strictObject({
          keyId: z.string().min(1),
          clientId: z.string().min(1),
          tenantId: TenantIdSchema,
          secret: z.string().min(32),
          scopes: z.array(ScopeSchema),
        }),
      )
      .parse(JSON.parse(raw));
    if (
      new Set(clients.map((c) => c.keyId)).size !== clients.length ||
      new Set(clients.map((c) => c.clientId)).size !== clients.length
    )
      throw new Error('Duplicate intake identity');
    return clients;
  } catch {
    throw new Error('Invalid ARBIO_INTAKE_CLIENTS configuration');
  }
};
export const signIntake = (
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  body: string,
) =>
  `v1=${createHmac('sha256', secret)
    .update(
      `v1:${timestamp}:${method.toUpperCase()}:${path}:${createHash('sha256').update(body).digest('hex')}`,
    )
    .digest('hex')}`;
export const serviceVerifier =
  (
    db: Db,
    clients: readonly IntakeClient[],
    now: () => string,
    requestsPerMinute = 120,
  ): ServiceVerifier =>
  async (req, operation) => {
    const id = req.get('X-Arbio-Key-Id');
    if (!id) return null;
    const client = clients.find((c) => c.keyId === id);
    const timestamp = req.get('X-Arbio-Timestamp') ?? '';
    const signature = req.get('X-Arbio-Signature') ?? '';
    if (!client || !/^\d{1,12}$/.test(timestamp) || !/^v1=[a-f0-9]{64}$/.test(signature))
      throw new ProblemError('signature_invalid', 401, 'Invalid intake credential');
    if (Math.abs(Date.parse(now()) / 1000 - Number(timestamp)) > 300)
      throw new ProblemError(
        'signature_timestamp_stale',
        401,
        'Intake timestamp outside permitted window',
      );
    const expected = signIntake(
      client.secret,
      timestamp,
      req.method,
      req.originalUrl,
      rawBodyOf(req),
    );
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
      throw new ProblemError('signature_invalid', 401, 'Invalid intake signature');
    if (!operation.scopes.every((s) => client.scopes.includes(s)))
      throw new ProblemError('insufficient_scope', 403, 'Intake client lacks required scope');
    const hash = createHash('sha256').update(`${id}:${signature}`).digest('hex');
    // The signature replay window is shared across API processes. Freshly signed retries dedupe by event id.
    await db.transaction(async (tx) => {
      const rows = await tx.execute(
        sql`INSERT INTO intake_signatures (digest, expires_at) VALUES (${hash}, ${new Date((Number(timestamp) + 300) * 1000).toISOString()}) ON CONFLICT DO NOTHING RETURNING digest`,
      );
      const result = Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? []);
      if (!result.length)
        throw new ProblemError('signature_invalid', 401, 'Intake signature already used');
      const bucket = Math.floor(Date.parse(now()) / 60000);
      const counts = await tx.execute(
        sql`INSERT INTO intake_rate_limits (key_id, bucket, count) VALUES (${id}, ${bucket}, 1) ON CONFLICT (key_id) DO UPDATE SET bucket = excluded.bucket, count = CASE WHEN intake_rate_limits.bucket = excluded.bucket THEN intake_rate_limits.count + 1 ELSE 1 END RETURNING count`,
      );
      const countRows = (Array.isArray(counts) ? counts : (counts as { rows: unknown[] }).rows) as {
        count: number;
      }[];
      if ((countRows[0]?.count ?? requestsPerMinute + 1) > requestsPerMinute)
        throw new ProblemError('rate_limited', 429, 'Intake client request limit exceeded');
      await tx.execute(sql`DELETE FROM intake_signatures WHERE expires_at < ${now()}`);
    });
    return client.clientId;
  };
