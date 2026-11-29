import { mkdir } from 'node:fs/promises';
import { type Notifier, notifierFromEnv } from '@arbio-station/notify';
import { type Clock, createJsonPmsAdapter, systemClock } from '@arbio-station/tickets';
import { and, inArray, isNull } from 'drizzle-orm';
import type { AppDeps } from './app.js';
import { createAuth } from './auth/better-auth.js';
import { checkOutLookupFrom, createGuestTokens } from './auth/guest-token.js';
import { createDiskBlobStore } from './blobs/blob-store.js';
import { createDatabase, type Database, type Db } from './db/client.js';
import { isGuestLinkRevoked } from './db/product.js';
import { attachments } from './db/schema.js';
import type { Env } from './env.js';
import { createLogger, type Logger } from './logging/logger.js';
import { DEFAULT_DATA_DIR } from './paths.js';
import { createStationHolder } from './station/runtime.js';
import type { StationDeps } from './station/station.js';
import { createEventBus } from './stream/bus.js';

export interface Runtime {
  readonly database: Database;
  readonly deps: AppDeps;
}

/** Ties uploads to a ticket (only ones not tied yet) and returns what it tied. */
export const attachmentClaims = (db: Db): NonNullable<StationDeps['attachments']> => ({
  claim: async (ids, ticketId) => {
    if (ids.length === 0) return [];
    return db
      .update(attachments)
      .set({ ticketId })
      .where(and(inArray(attachments.attachmentId, [...ids]), isNull(attachments.ticketId)))
      .returning({
        attachmentId: attachments.attachmentId,
        kind: attachments.kind,
        contentType: attachments.contentType,
        sizeBytes: attachments.sizeBytes,
      });
  },
});

/**
 * Opens the database (PGlite on disk by default, migrated here; Postgres via DATABASE_URL is
 * migrated with `pnpm db:migrate` by the owner role), the PMS adapter, the notifier (once, from
 * the environment) and builds the app dependencies. The real clock everywhere; the station
 * replays the event store and starts with whatever exists (zero tickets on a fresh database).
 */
export const createRuntime = async (
  env: Env,
  options: { readonly logger?: Logger; readonly clock?: Clock; readonly notifier?: Notifier } = {},
): Promise<Runtime> => {
  const logger = options.logger ?? createLogger({ level: env.logLevel });
  const clock = options.clock ?? systemClock;
  if (!env.databaseUrl && env.pgliteDir) await mkdir(env.pgliteDir, { recursive: true });
  const database = createDatabase({
    databaseUrl: env.databaseUrl,
    pgliteDir: env.pgliteDir,
    requireTls: env.isProduction,
  });
  if (database.kind === 'pglite') await database.migrate();
  const pms = await createJsonPmsAdapter(env.arbioDataDir ?? DEFAULT_DATA_DIR);
  const bus = createEventBus();
  const notifier = options.notifier ?? notifierFromEnv(process.env);
  const station = await createStationHolder({
    db: database.db,
    pack: pms,
    bus,
    logger,
    clock,
    notifications: {
      notifier,
      staffAlertEmails: env.staffAlertEmails,
      publicBaseUrl: env.publicBaseUrl,
    },
    attachments: attachmentClaims(database.db),
    ...(env.googleApiKey
      ? { ai: { apiKey: env.googleApiKey, model: env.geminiPlannerModel } }
      : {}),
  });
  const deps: AppDeps = {
    env,
    db: database.db,
    auth: createAuth({ db: database.db, env, logger }),
    bus,
    station,
    pack: pms,
    clock,
    logger,
    blobs: createDiskBlobStore(env.attachmentsDir),
    // Guest links follow the occupancy overlay (bookings and extensions added at runtime) and
    // are refused once revoked.
    guestTokens: createGuestTokens({
      secret: env.guestTokenSecret,
      clock,
      checkOutOf: (reservationId) => checkOutLookupFrom(station.current().data)(reservationId),
      isRevoked: (jti) => isGuestLinkRevoked(database.db, jti),
    }),
  };
  return { database, deps };
};
