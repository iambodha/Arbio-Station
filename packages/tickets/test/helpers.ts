import { fileURLToPath } from 'node:url';
import { loadArbioDataSource } from '../src/data/load.js';
import type { ArbioDataSource } from '../src/data/source.js';

export const DATA_DIR = fileURLToPath(new URL('../../../arbio_data/data', import.meta.url));

let cached: Promise<ArbioDataSource> | undefined;

/** The real data pack, loaded once per test file. */
export const packData = (): Promise<ArbioDataSource> => {
  cached ??= loadArbioDataSource(DATA_DIR);
  return cached;
};

/** Saturday 28 November 2026, 10:00 Europe/Berlin. */
export const SNAPSHOT = new Date('2026-11-28T10:00:00+01:00');

export const at = (isoLocalBerlin: string): Date => new Date(`${isoLocalBerlin}+01:00`);
