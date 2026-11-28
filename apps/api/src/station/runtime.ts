import {
  type ArbioDataSource,
  type Clock,
  type IdGenerator,
  randomIdGenerator,
  SequentialIdGenerator,
  SimulatedClock,
} from '@arbio-station/tickets';
import { createTestDatabase, type Db } from '../db/client.js';
import type { Logger } from '../logging/logger.js';
import type { EventBus } from '../stream/bus.js';
import { bootstrapDemo, DEMO_START } from './demo.js';
import { StationHolder, type StationInstance } from './holder.js';
import { Station } from './station.js';

export interface StationRuntimeOptions {
  readonly demoMode: boolean;
  /** The main database (production: Postgres via DATABASE_URL). */
  readonly db: Db;
  readonly pack: ArbioDataSource;
  readonly bus: EventBus;
  readonly logger: Logger;
  /** Business clock outside demo mode (default: system clock). */
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
}

/** A demo station: its own in-memory database, a simulated clock at the snapshot, the bootstrap. */
export const createDemoInstance = async (
  options: Pick<StationRuntimeOptions, 'pack' | 'bus' | 'logger'>,
): Promise<StationInstance> => {
  const database = await createTestDatabase();
  const clock = new SimulatedClock(DEMO_START);
  const station = await Station.open({
    db: database.db,
    pack: options.pack,
    clock,
    ids: new SequentialIdGenerator(),
    bus: options.bus,
    logger: options.logger,
  });
  const [boot] = await bootstrapDemo(station);
  if (boot && boot.errors.length > 0) {
    options.logger.warn('demo bootstrap had errors', { errors: boot.errors.length });
  }
  return { station, db: database.db, demoClock: clock, close: () => database.close() };
};

/**
 * Outside demo mode the station writes to the main database with the system clock and random
 * ids. In demo mode it runs on its own in-memory database (never the production events) and
 * can be reset to the snapshot.
 */
export const createStationHolder = async (
  options: StationRuntimeOptions,
): Promise<StationHolder> => {
  if (options.demoMode) {
    const fresh = () => createDemoInstance(options);
    return new StationHolder(await fresh(), fresh);
  }
  const station = await Station.open({
    db: options.db,
    pack: options.pack,
    clock: options.clock ?? { now: () => new Date() },
    ids: options.ids ?? randomIdGenerator,
    bus: options.bus,
    logger: options.logger,
  });
  return new StationHolder({
    station,
    db: options.db,
    demoClock: null,
    close: async () => undefined,
  });
};
