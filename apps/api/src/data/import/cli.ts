import { accessSecretCipherFromEnv } from '../../db/access-secrets.js';
import { createDatabase } from '../../db/client.js';
import { DEFAULT_DATA_DIR } from '../../paths.js';
import { importArbioPack } from './importer.js';

/**
 * `pnpm --filter @arbio-station/api import:pack`
 * Applies migrations, then imports the data pack (idempotent) and prints the report as JSON:
 * row counts, inserted/updated/unchanged per table, checksums, vaulted secret counts. Never
 * prints a secret value. Run it as the schema owner (like db:migrate), not as arbio_app.
 *
 * Env: DATABASE_URL (owner role) or PGLITE_DIR, ACCESS_SECRETS_KEY (32 bytes, base64),
 * ARBIO_DATA_DIR (optional, default <repo>/arbio_data/data).
 */
const main = async (): Promise<void> => {
  const databaseUrl = process.env.DATABASE_URL ?? null;
  const pgliteDir = process.env.PGLITE_DIR ?? null;
  if (!databaseUrl && !pgliteDir) {
    throw new Error('import:pack needs DATABASE_URL (owner role) or PGLITE_DIR');
  }
  const cipher = accessSecretCipherFromEnv();
  const database = createDatabase({
    databaseUrl,
    pgliteDir,
    requireTls: process.env.NODE_ENV === 'production',
  });
  try {
    await database.migrate();
    const report = await importArbioPack(database.db, {
      dataDir: process.env.ARBIO_DATA_DIR ?? DEFAULT_DATA_DIR,
      cipher,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await database.close();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'import failed'}\n`);
  process.exit(1);
});
