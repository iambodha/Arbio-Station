import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type Database } from '../src/db/client.js';
import { reservations, tenants } from '../src/db/evidence-schema.js';
import { createLogger } from '../src/logging/logger.js';
import { DEFAULT_DATA_DIR } from '../src/paths.js';
import { seedPackIfEmpty } from '../src/platform/demo-seed.js';
import { createTestApp, jsonRequest, provision, signInWithTotp } from './helpers/app.js';

const logger = createLogger({ sink: () => {}, level: 'error' });

describe('seedPackIfEmpty', () => {
  let database: Database;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(() => database.close());

  const run = (extra: Record<string, unknown> = {}) =>
    seedPackIfEmpty({
      db: database.db,
      logger,
      dataDir: DEFAULT_DATA_DIR,
      isProduction: false,
      processEnv: {},
      ...extra,
    });
  const counts = async () => ({
    t: (await database.db.select({ n: count() }).from(tenants))[0]?.n,
    r: (await database.db.select({ n: count() }).from(reservations))[0]?.n,
  });

  it('is off in production unless explicitly enabled', async () => {
    expect(await run({ isProduction: true })).toBe('skipped');
    expect((await counts()).t).toBe(0);
  });

  it('imports into an empty database, then adds nothing on a second run', async () => {
    expect(await run()).toBe('imported');
    const first = await counts();
    expect(first.t).toBe(1);
    expect(first.r).toBeGreaterThan(0);
    const known = await database.db
      .select({ id: reservations.id })
      .from(reservations)
      .where(eq(reservations.id, 'rsv-03585cf0370c'));
    expect(known).toHaveLength(1);
    expect(await run()).toBe('already_present');
    expect(await counts()).toEqual(first);
  });

  it('logs and continues when the pack directory is missing', async () => {
    const empty = await createTestDatabase();
    try {
      expect(
        await seedPackIfEmpty({
          db: empty.db,
          logger,
          dataDir: '/nonexistent/pack',
          isProduction: false,
          processEnv: {},
        }),
      ).toBe('pack_missing');
    } finally {
      await empty.close();
    }
  });
});

describe('GET /v1/me', () => {
  it('401 problem+json without a session, 200 with tenant/scopes/runtime for staff', async () => {
    const t = await createTestApp();
    try {
      const anon = await jsonRequest(t, 'GET', '/v1/me');
      expect(anon.status).toBe(401);
      expect(anon.headers.get('content-type')).toContain('application/problem+json');
      const cookie = await signInWithTotp(t, await provision(t));
      const res = await jsonRequest(t, 'GET', '/v1/me', undefined, cookie);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        actor: unknown;
        tenant: { id: string };
        scopes: string[];
        runtime: unknown;
      };
      expect(body.actor).toMatchObject({ kind: 'staff', mfaVerified: true });
      expect(body.tenant.id).toMatch(/^ten_/);
      expect(body.scopes).toContain('me:read');
      expect(body.runtime).toEqual({ mode: 'simulation', demo: false });
    } finally {
      await t.close();
    }
  });
});
