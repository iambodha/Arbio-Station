import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { count } from 'drizzle-orm';
import { importArbioPack } from '../data/import/importer.js';
import {
  ACCESS_SECRETS_KEY_ENV,
  accessSecretCipherFromEnv,
  createAccessSecretCipher,
} from '../db/access-secrets.js';
import type { Db } from '../db/client.js';
import { tenants } from '../db/evidence-schema.js';
import type { Logger } from '../logging/logger.js';

export type DemoSeedResult = 'skipped' | 'imported' | 'already_present' | 'pack_missing';

/**
 * Dev/demo convenience: an empty database gets the Arbio data pack so a seeded reservation
 * exists (POST /v1/conversations needs tenant + reservation + unit). Idempotent: any existing
 * tenant means "already seeded". Production only runs it with ARBIO_SEED_PACK=true.
 */
export const seedPackIfEmpty = async (opts: {
  readonly db: Db;
  readonly logger: Logger;
  readonly dataDir: string;
  readonly isProduction: boolean;
  readonly enabled?: boolean;
  readonly processEnv?: NodeJS.ProcessEnv;
}): Promise<DemoSeedResult> => {
  const { db, logger, dataDir } = opts;
  const penv = opts.processEnv ?? process.env;
  const enabled = opts.enabled ?? (!opts.isProduction || penv.ARBIO_SEED_PACK === 'true');
  if (!enabled) return 'skipped';
  const [row] = await db.select({ n: count() }).from(tenants);
  if ((row?.n ?? 0) > 0) return 'already_present';
  try {
    await access(dataDir);
  } catch {
    logger.warn('data pack not found; starting without seeded reservations', {
      code: 'pack_missing',
    });
    return 'pack_missing';
  }
  // Without a configured vault key the demo uses a throwaway one (access codes stay sealed).
  const cipher = penv[ACCESS_SECRETS_KEY_ENV]
    ? accessSecretCipherFromEnv(penv)
    : createAccessSecretCipher(randomBytes(32));
  const report = await importArbioPack(db, { dataDir, cipher });
  logger.info('seeded empty database from the Arbio data pack', {
    tenantId: report.tenantId,
    tables: Object.keys(report.tables).length,
  });
  return 'imported';
};
