import { type Clock, loadArbioDataSource, systemClock } from '@arbio-station/tickets';
import type { AppDeps } from './app.js';
import { createAuth } from './auth/better-auth.js';
import { checkOutLookupFrom, createGuestTokens } from './auth/guest-token.js';
import { policyScopesFor } from './composition/context.js';
import { createDatabase, type Database } from './db/client.js';
import type { Env } from './env.js';
import { intakeClients, serviceVerifier } from './intake/hmac.js';
import { createLogger, type Logger } from './logging/logger.js';
import { DEFAULT_DATA_DIR } from './paths.js';
import { createStationHolder } from './station/runtime.js';
import { createEventBus } from './stream/bus.js';

export interface Runtime {
  readonly database: Database;
  readonly deps: AppDeps;
}

/**
 * Opens the database (migrating PGlite automatically; Postgres is migrated with
 * `pnpm db:migrate` by the owner role) and builds the app dependencies from the environment.
 */
export const createRuntime = async (
  env: Env,
  options: { readonly logger?: Logger; readonly clock?: Clock } = {},
): Promise<Runtime> => {
  const logger = options.logger ?? createLogger({ level: env.logLevel });
  const clock = options.clock ?? systemClock;
  const database = createDatabase({
    databaseUrl: env.databaseUrl,
    pgliteDir: env.pgliteDir,
    requireTls: env.isProduction,
  });
  if (database.kind === 'pglite') await database.migrate();
  const data = await loadArbioDataSource(env.arbioDataDir ?? DEFAULT_DATA_DIR);
  const bus = createEventBus();
  const station = await createStationHolder({
    demoMode: env.demoMode,
    db: database.db,
    pack: data,
    bus,
    logger,
    clock,
  });
  const clients = intakeClients();
  const deps: AppDeps = {
    env,
    db: database.db,
    auth: createAuth({ db: database.db, env, logger, clock }),
    bus,
    station,
    pack: data,
    clock,
    logger,
    // Guest links follow business time and the occupancy overlay: in demo mode the simulated
    // clock and the demo station's data (new bookings, extensions); otherwise the real ones.
    guestTokens: createGuestTokens({
      secret: env.guestTokenSecret,
      clock: { now: () => (station.demoClock() ?? clock).now() },
      checkOutOf: (reservationId) => checkOutLookupFrom(station.current().data)(reservationId),
    }),
    authorization: {
      verifyService: serviceVerifier(database.db, clients, () => clock.now().toISOString()),
      scopesFor: (principal) =>
        principal.kind === 'service'
          ? (clients.find((c) => c.clientId === principal.clientId)?.scopes ?? [])
          : policyScopesFor(principal),
    },
  };
  return { database, deps };
};
