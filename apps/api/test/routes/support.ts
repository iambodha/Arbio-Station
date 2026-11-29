import { type OperationsSnapshot, systemClock } from '@arbio-station/tickets';
import { createGuestTokens } from '../../src/auth/guest-token.js';
import { operationsOf } from '../../src/composition/operations.js';
import type { Db } from '../../src/db/client.js';
import { tenants } from '../../src/db/evidence-schema.js';
import { loadEnv } from '../../src/env.js';
import { context, fixture, problemOf, tool } from '../cases/fixtures.js';
import {
  createTestApp,
  jsonRequest,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from '../helpers/app.js';
import { testEnvVars } from '../helpers/env.js';

export interface Frame {
  readonly id: string | null;
  readonly event: string | null;
  readonly data: Record<string, unknown>;
}

/** Reads SSE frames until `until(frames)` holds or `ms` passed, then closes the stream. */
export const readFrames = async (
  res: Response,
  until: (frames: readonly Frame[]) => boolean,
  ms = 10_000,
): Promise<Frame[]> => {
  if (!res.body) throw new Error('no stream body');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const frames: Frame[] = [];
  const deadline = Date.now() + ms;
  let buffer = '';
  try {
    while (!until(frames) && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), deadline - Date.now())),
      ]);
      if (!chunk || chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      for (let at = buffer.indexOf('\n\n'); at !== -1; at = buffer.indexOf('\n\n')) {
        const lines = buffer.slice(0, at).split('\n');
        buffer = buffer.slice(at + 2);
        const field = (name: string) =>
          lines.filter((l) => l.startsWith(`${name}: `)).map((l) => l.slice(name.length + 2));
        const data = field('data').join('\n');
        if (data) {
          frames.push({
            id: field('id')[0] ?? null,
            event: field('event')[0] ?? null,
            data: JSON.parse(data) as Record<string, unknown>,
          });
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return frames;
};

export const TENANT = 'ten_00000001';
export const OTHER_TENANT = 'ten_00000002';

/** W1's case tenant FK requires credential tenants before opening fixture cases. */
export const seedRouteTenants = async (db: Db) => {
  await db
    .insert(tenants)
    .values(
      [TENANT, OTHER_TENANT].map((id) => ({
        id,
        slug: id,
        name: 'Route fixture tenant',
        defaultTimezone: 'Europe/Berlin',
        defaultLanguage: 'de',
        sourceLineage: {
          sourceSystem: 'station' as const,
          sourceFile: 'test/routes/support.ts',
          sourceRecordId: id,
          sourcePath: null,
          snapshotAt: null,
          importBatchId: null,
          contentSha256: '0'.repeat(64),
        },
      })),
    )
    .onConflictDoNothing();
};

/**
 * A test app on the fixtures' tenant, plus signed-in staff: `member` and `lead` of the
 * fixtures' case team (property_management_de), `outsider` of another team, and `foreigner`, a
 * senior lead of the same team in another tenant.
 */
export const routeTestApp = async () => {
  const env = loadEnv(testEnvVars());
  const t: TestApp = await createTestApp({
    // Guest tokens for any reservation (the staff routes must refuse them).
    guestTokens: createGuestTokens({
      secret: env.guestTokenSecret,
      clock: systemClock,
      checkOutOf: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    }),
    operations: {
      systemTenantId: TENANT,
      tool: (id) => tool(id, id === 'maintenance.test_change' ? 'approval' : 'safe_auto'),
    },
  });
  await seedRouteTenants(t.deps.db);
  const member = await signInWithTotp(
    t,
    await provision(t, staffSpec({ team: 'property_management_de', tenantId: TENANT })),
  );
  const lead = await signInWithTotp(
    t,
    await provision(
      t,
      staffSpec({ team: 'property_management_de', role: 'lead', tenantId: TENANT }),
    ),
  );
  const outsider = await signInWithTotp(t, await provision(t, staffSpec({ tenantId: TENANT })));
  // Same team, senior lead (sees every team's cases) — but of another tenant.
  const foreigner = await signInWithTotp(
    t,
    await provision(
      t,
      staffSpec({
        team: 'property_management_de',
        role: 'lead',
        senior: true,
        tenantId: OTHER_TENANT,
      }),
    ),
  );
  // Senior lead of another team, same tenant: elevated, so sees every team's cases.
  const elevated = await signInWithTotp(
    t,
    await provision(t, staffSpec({ role: 'lead', senior: true, tenantId: TENANT })),
  );
  const ops = operationsOf(t.deps);
  let key = 0;
  /** A /v1 call with the staff cookie (mutations get a fresh Idempotency-Key). */
  const call = (
    method: string,
    path: string,
    cookie: string | undefined,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    jsonRequest(t, method, path, body, cookie, {
      ...(method === 'GET' ? {} : { 'idempotency-key': `route-test-${++key}` }),
      ...headers,
    });
  /** Opens fixture case `n` (team property_management_de) through the case service. */
  const seed = async (n: number, edit: (s: OperationsSnapshot) => void = () => undefined) => {
    const s = fixture(n);
    edit(s);
    const opened = await ops.cases.execute(
      context(),
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { ifMatch: 0 },
    );
    return opened.case as OperationsSnapshot['case'];
  };
  /** Opens fixture case `n` in another tenant (same ids as the fixtures' tenant may use). */
  const seedIn = async (tenantId: string, n: number, edit: (s: OperationsSnapshot) => void) => {
    const s = fixture(n);
    s.case.tenantId = tenantId;
    for (const p of s.problems) p.tenantId = tenantId;
    edit(s);
    await ops.cases.execute(
      { ...context(), tenantId },
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { ifMatch: 0 },
    );
  };
  return { t, ops, member, lead, outsider, elevated, foreigner, call, seed, seedIn };
};
