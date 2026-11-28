import { createDatabase } from '../db/client.js';

/**
 * `pnpm --filter @arbio-station/api db:migrate`
 * Applies the committed migrations (apps/api/drizzle). For Postgres, run it with a
 * DATABASE_URL of the schema owner role, not the API's arbio_app login (which has no DDL rights).
 * Only DATABASE_URL / PGLITE_DIR are read: no other secrets are needed to migrate.
 */
const main = async (): Promise<void> => {
  const databaseUrl = process.env.DATABASE_URL ?? null;
  const pgliteDir = process.env.PGLITE_DIR ?? null;
  if (!databaseUrl && !pgliteDir) {
    throw new Error('db:migrate needs DATABASE_URL (owner role) or PGLITE_DIR');
  }
  const database = createDatabase({
    databaseUrl,
    pgliteDir,
    requireTls: process.env.NODE_ENV === 'production',
  });
  try {
    await database.migrate();
    process.stdout.write(`migrations applied (${database.kind})\n`);
  } finally {
    await database.close();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'migration failed'}\n`);
  process.exit(1);
});
