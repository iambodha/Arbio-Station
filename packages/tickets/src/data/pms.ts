import { type CoreConfig, defaultConfig } from '../config/index.js';
import { loadArbioDataSource } from './load.js';
import type { ArbioDataSource } from './source.js';

/**
 * The read-only PMS adapter (docs/product/ARCHITECTURE.md §4): everything the product knows
 * about units, buildings, reservations, guests, locks and knowledge comes through this port.
 * v1 has one implementation over Arbio's JSON export (`arbio_data/data`); a real PMS
 * (Hostaway, apaleo, …) implements the same interface later. Only apps/api reads it: browsers
 * and the voice server get guest-scoped views through the API.
 */
export type PmsAdapter = ArbioDataSource;

/** The JSON adapter: reads and validates every file once (read-only, never writes). */
export const createJsonPmsAdapter = (
  dir: string,
  config: CoreConfig = defaultConfig,
): Promise<PmsAdapter> => loadArbioDataSource(dir, config);
