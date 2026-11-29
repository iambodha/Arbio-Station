import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Default data pack location: <repo>/arbio_data/data (read-only). Override: ARBIO_DATA_DIR. */
export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../../arbio_data/data', import.meta.url));

/** apps/api (relative env paths resolve against it, wherever the process was started). */
export const API_DIR = fileURLToPath(new URL('..', import.meta.url));

/** PGlite on disk by default (dev); production uses DATABASE_URL. */
export const DEFAULT_PGLITE_DIR = '.data/pglite';
export const DEFAULT_ATTACHMENTS_DIR = '.data/attachments';

export const resolveApiPath = (p: string): string => (isAbsolute(p) ? p : resolve(API_DIR, p));
