import type { SimulatedClock } from '@arbio-station/tickets';
import type { Db } from '../db/client.js';
import type { Station } from './station.js';

/** A running station and the database it writes to. */
export interface StationInstance {
  readonly station: Station;
  readonly db: Db;
  /** Demo mode: the simulated business clock that /demo/advance moves. */
  readonly demoClock: SimulatedClock | null;
  /** Closes resources the instance owns (a demo database); no-op otherwise. */
  close(): Promise<void>;
}

/**
 * Holds the current station. Routes read `current()` on every request, so the demo reset can
 * replace the whole station (a fresh, empty event database: the append-only events table is
 * never edited) without restarting the server.
 */
export class StationHolder {
  #instance: StationInstance;
  readonly #fresh: (() => Promise<StationInstance>) | null;

  constructor(instance: StationInstance, fresh: (() => Promise<StationInstance>) | null = null) {
    this.#instance = instance;
    this.#fresh = fresh;
  }

  current(): Station {
    return this.#instance.station;
  }

  db(): Db {
    return this.#instance.db;
  }

  demoClock(): SimulatedClock | null {
    return this.#instance.demoClock;
  }

  get canReset(): boolean {
    return this.#fresh !== null;
  }

  /** Demo only: a new station on a new database; the old one is closed. */
  async reset(): Promise<Station> {
    if (!this.#fresh) throw new Error('This station cannot be reset');
    const next = await this.#fresh();
    const previous = this.#instance;
    this.#instance = next;
    await previous.close();
    return next.station;
  }

  async close(): Promise<void> {
    await this.#instance.close();
  }
}
