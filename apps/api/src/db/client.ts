import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import { migrate as migratePostgres } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as evidenceSchema from './evidence-schema.js';
import * as coreSchema from './schema.js';

const schema = { ...coreSchema, ...evidenceSchema };
export type Schema = typeof schema;

/** Drizzle handle shared by both drivers (PGlite in dev/tests, postgres.js in production). */
export type Db = PgDatabase<PgQueryResultHKT, Schema>;

export interface Database {
  readonly kind: 'pglite' | 'postgres';
  readonly db: Db;
  /** Applies the committed migrations in apps/api/drizzle (idempotent). */
  migrate(): Promise<void>;
  /** Runs raw SQL (scripts and tests only; never with request input). */
  exec(sqlText: string): Promise<void>;
  close(): Promise<void>;
}

export interface DatabaseOptions {
  /** postgres:// URL of a managed Postgres (EU region). Unset → PGlite. */
  readonly databaseUrl?: string | null;
  /** PGlite data directory; unset → in-memory. Ignored when databaseUrl is set. */
  readonly pgliteDir?: string | null;
  /** Require TLS for postgres.js unless the URL sets sslmode itself. Default: true. */
  readonly requireTls?: boolean;
}

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

const createPglite = (dir: string | null): Database => {
  const client = dir ? new PGlite(dir) : new PGlite();
  const db = drizzlePglite({ client, schema });
  return {
    kind: 'pglite',
    db,
    migrate: () => migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    exec: async (sqlText) => {
      await client.exec(sqlText);
    },
    close: () => client.close(),
  };
};

const createPostgres = (url: string, requireTls: boolean): Database => {
  const hasSslMode = /[?&]sslmode=/.test(url);
  const client = postgres(url, {
    max: 10,
    // Keep logs quiet: postgres.js would print NOTICEs (e.g. from migrations) to stdout.
    onnotice: () => {},
    ...(requireTls && !hasSslMode ? { ssl: 'require' as const } : {}),
  });
  const db = drizzlePostgres({ client, schema });
  return {
    kind: 'postgres',
    db,
    migrate: () => migratePostgres(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    exec: async (sqlText) => {
      await client.unsafe(sqlText);
    },
    close: () => client.end({ timeout: 5 }),
  };
};

/**
 * Opens the database: postgres.js when databaseUrl is set (production: managed Postgres in an
 * EU region, TLS required), otherwise PGlite (in-memory, or a directory for a persistent dev DB).
 * No Docker needed for development or tests.
 */
export const createDatabase = (options: DatabaseOptions = {}): Database =>
  options.databaseUrl
    ? createPostgres(options.databaseUrl, options.requireTls ?? true)
    : createPglite(options.pgliteDir ?? null);

/** In-memory PGlite with all migrations applied. For tests. */
export const createTestDatabase = async (): Promise<Database> => {
  const database = createPglite(null);
  await database.migrate();
  return database;
};
