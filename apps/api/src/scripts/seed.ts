import { eq } from 'drizzle-orm';
import { demoStaffSpecs, formatCredentials, provisionStaffAccounts } from '../auth/provision.js';
import { createDatabase } from '../db/client.js';
import { user } from '../db/schema.js';
import { EnvError, loadEnv } from '../env.js';
import { createLogger } from '../logging/logger.js';

/**
 * `pnpm --filter @arbio-station/api seed [--reset]`
 * Creates one demo staff account per team (+ PM leads, + a senior) with random passwords and
 * TOTP secrets, printed to stdout only. Needs a persistent database (DATABASE_URL or
 * PGLITE_DIR); existing accounts are skipped unless --reset (then deleted and recreated).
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
