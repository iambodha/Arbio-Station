import {
  type ArbioDataSource,
  type Clock,
  type IdGenerator,
  randomIdGenerator,
  systemClock,
} from '@arbio-station/tickets';
import type { Db } from '../db/client.js';
import type { Logger } from '../logging/logger.js';
import type { EventBus } from '../stream/bus.js';
import { createGeminiPlanner } from './gemini-planner.js';
import { StationHolder } from './holder.js';
import { Station, type StationDeps } from './station.js';

export interface StationRuntimeOptions {
  /** The main database (production: Postgres via DATABASE_URL; dev: PGlite on disk). */
  readonly db: Db;
  readonly pack: ArbioDataSource;
  readonly bus: EventBus;
  readonly logger: Logger;
  /** Business clock: the wall clock (tests inject their own). */
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly notifications?: StationDeps['notifications'];
  readonly attachments?: StationDeps['attachments'];
  /** Gemini ticket planner; unset → rules only. */
  readonly ai?: { readonly apiKey: string; readonly model: string };
}

/**
 * The station on the main database with the real clock and random ids. It replays the event
 * store at boot (occupancy, job plan, dedupe) and starts with whatever tickets exist: zero on a
 * fresh database.
 */
export const createStationHolder = async (
  options: StationRuntimeOptions,
): Promise<StationHolder> => {
  const station = await Station.open({
    db: options.db,
    pack: options.pack,
    clock: options.clock ?? systemClock,
    ids: options.ids ?? randomIdGenerator,
    bus: options.bus,
    logger: options.logger,
    ...(options.notifications ? { notifications: options.notifications } : {}),
    ...(options.attachments ? { attachments: options.attachments } : {}),
    ...(options.ai
      ? {
          planner: createGeminiPlanner({
            apiKey: options.ai.apiKey,
            model: options.ai.model,
            logger: options.logger,
          }),
        }
      : {}),
  });
  options.logger.info('ticket planner', {
    planner: options.ai ? `llm:${options.ai.model}` : 'rules@1',
  });
  return new StationHolder({ station, db: options.db });
};
