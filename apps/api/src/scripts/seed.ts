import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { demoStaffSpecs, formatCredentials, provisionStaffAccounts } from '../auth/provision.js';
import { importArbioPack } from '../data/import/index.js';
import {
  ACCESS_SECRETS_KEY_ENV,
  type AccessSecretCipher,
  accessSecretCipherFromEnv,
  createAccessSecretCipher,
  parseAccessSecretsKey,
} from '../db/access-secrets.js';
import { createDatabase } from '../db/client.js';
import { user } from '../db/schema.js';
import { EnvError, loadEnv } from '../env.js';
import { createLogger } from '../logging/logger.js';
import { DEFAULT_DATA_DIR } from '../paths.js';

/**
 * `pnpm --filter @arbio-station/api seed [--reset]`
 * Imports the Arbio data pack (when arbio_data is present) and creates one demo staff account per
 * team (+ PM leads, + a senior) with random passwords and TOTP secrets, printed to stdout only.
 * Needs a persistent database (DATABASE_URL or PGLITE_DIR); existing accounts are skipped unless
 * --reset (then deleted and recreated).
 */
const main = async (): Promise<void> => {
  const env = loadEnv();
  if (env.isProduction) {
    throw new Error('seed CLI is disabled in production');
  }
  if (!env.databaseUrl && !env.pgliteDir) {
    throw new Error('seed needs a persistent database: set DATABASE_URL or PGLITE_DIR');
  }
  const reset = process.argv.includes('--reset');
  const logger = createLogger({ level: env.logLevel });
  const database = createDatabase({
    databaseUrl: env.databaseUrl,
    pgliteDir: env.pgliteDir,
    requireTls: env.isProduction,
  });
  try {
    await database.migrate();
    const dataDir = env.arbioDataDir ?? DEFAULT_DATA_DIR;
    if (existsSync(resolve(dataDir, '_meta.json'))) {
      let cipher: AccessSecretCipher;
      if (process.env[ACCESS_SECRETS_KEY_ENV]?.trim()) {
        cipher = accessSecretCipherFromEnv();
      } else {
        const devKey = createHash('sha256')
          .update('arbio-dev-local-access-secrets')
          .digest('base64');
        cipher = createAccessSecretCipher(parseAccessSecretsKey(devKey));
        logger.warn(
          'ACCESS_SECRETS_KEY is unset; derived a local ephemeral dev cipher key for seed import',
          { code: 'dev_access_secrets_key_derived' },
        );
      }
      const report = await importArbioPack(database.db, { dataDir, cipher });
      process.stdout.write(
        `imported data pack ${report.tenantId} (changed=${report.changed}, batch=${report.importBatchId})\n`,
      );
    }
    const specs = [];
    for (const spec of demoStaffSpecs()) {
      const [existing] = await database.db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, spec.email));
      if (existing && !reset) {
        process.stdout.write(`skip ${spec.staffId}: account exists (use --reset)\n`);
        continue;
      }
      if (existing) await database.db.delete(user).where(eq(user.id, existing.id));
      specs.push(spec);
    }
    const accounts = await provisionStaffAccounts({ db: database.db, env, logger }, specs);
    process.stdout.write(formatCredentials(accounts));
  } finally {
    await database.close();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof EnvError || error instanceof Error ? error.message : 'seed failed'}\n`,
  );
  process.exit(1);
});
