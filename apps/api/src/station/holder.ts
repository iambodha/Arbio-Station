import type { Db } from '../db/client.js';
import type { Station } from './station.js';

/** A running station and the database it writes to. */
export interface StationInstance {
  readonly station: Station;
  readonly db: Db;
}

/** Holds the station and its database (one per process; routes read `current()`). */
export class StationHolder {
  readonly #instance: StationInstance;

  constructor(instance: StationInstance) {
    this.#instance = instance;
  }

  current(): Station {
    return this.#instance.station;
  }

  db(): Db {
    return this.#instance.db;
  }

  async close(): Promise<void> {}
}
