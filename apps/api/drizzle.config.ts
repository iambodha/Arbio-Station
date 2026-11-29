import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit config. `pnpm db:generate` writes SQL migrations to ./drizzle from
 * src/db/schema.ts; they are committed. No database connection is needed to generate.
 * Migrations are applied by src/db/client.ts (PGlite, automatically) or by
 * `pnpm db:migrate` (Postgres via DATABASE_URL, run as the schema owner role).
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: [
    './src/db/schema.ts',
    './src/cases/schema.ts',
    './src/db/evidence-schema.ts',
    './src/agent/schema.ts',
    './src/http/idempotency-schema.ts',
    './src/jobs/schema.ts',
  ],
  out: './drizzle',
  strict: true,
  verbose: true,
});
