import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RequestContext, Scope } from '@arbio-station/contracts';
import { type ImportReport, importArbioPack } from '../../src/data/import/index.js';
import { type AccessSecretCipher, createAccessSecretCipher } from '../../src/db/access-secrets.js';
import { createTestDatabase, type Database } from '../../src/db/client.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';

/** Test-only vault key (never a real key). */
export const TEST_CIPHER: AccessSecretCipher = createAccessSecretCipher(Buffer.alloc(32, 7));
export const TENANT = 'ten_7f3c2a105b8e4c619d2f0a1b2c3d4e5f';
export const SNAPSHOT = new Date('2026-11-28T09:00:00.000Z');

export interface ImportedDb {
  readonly database: Database;
  readonly report: ImportReport;
}

export const importedDatabase = async (): Promise<ImportedDb> => {
  const database = await createTestDatabase();
  const report = await importArbioPack(database.db, {
    dataDir: DEFAULT_DATA_DIR,
    cipher: TEST_CIPHER,
  });
  return { database, report };
};

export const rawPackFile = <T>(name: string): T =>
  JSON.parse(readFileSync(join(DEFAULT_DATA_DIR, name), 'utf8')) as T;

const STAFF_SCOPES: Scope[] = [
  'evidence:read',
  'history:read',
  'feedback:write',
  'feedback:read',
  'cases:resolve',
  'properties:read',
  'reservations:read',
];

export const staffCtx = (extra: Scope[] = []): RequestContext => ({
  tenantId: TENANT as RequestContext['tenantId'],
  actor: {
    kind: 'staff',
    staffId: 'sophie.wendt',
    team: 'property_management_de',
    roles: ['member'],
    sessionId: 'sess-test',
    mfaVerified: true,
  },
  scopes: [...STAFF_SCOPES, ...extra],
  correlationId: 'corr-test-0001',
});

export const guestCtx = (
  reservationId: string,
  scopes: Scope[] = ['guest:stay:read'],
): RequestContext => ({
  tenantId: TENANT as RequestContext['tenantId'],
  actor: {
    kind: 'guest',
    guestId: null,
    reservationId: reservationId as never,
    sessionId: 'guest-sess',
    verification: 'guest_link',
  },
  scopes,
  correlationId: 'corr-test-0002',
});

export const agentCtx = (): RequestContext => ({
  tenantId: TENANT as RequestContext['tenantId'],
  actor: {
    kind: 'agent',
    agentId: 'station',
    runId: 'run_test0001' as never,
    plannerId: 'rules@1',
  },
  scopes: ['evidence:read', 'history:read'],
  correlationId: 'corr-test-0003',
});

export const systemCtx = (): RequestContext => ({
  tenantId: TENANT as RequestContext['tenantId'],
  actor: { kind: 'system', component: 'importer' },
  scopes: [],
  correlationId: 'corr-test-0004',
});
