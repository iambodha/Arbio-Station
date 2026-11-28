import { fileURLToPath } from 'node:url';

/** Default data pack location: <repo>/arbio_data/data (read-only). Override: ARBIO_DATA_DIR. */
export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../../arbio_data/data', import.meta.url));
