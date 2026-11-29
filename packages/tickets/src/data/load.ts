import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';
import { type CoreConfig, defaultConfig } from '../config/index.js';
import { createArbioDataSource } from './in-memory.js';
import { type ArbioPack, PACK_FILES } from './schemas.js';
import type { ArbioDataSource } from './source.js';

export class DataPackError extends Error {
  constructor(
    readonly file: string,
    readonly issues: z.ZodError['issues'],
  ) {
    super(
      `Invalid data in ${file}: ${issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
    );
    this.name = 'DataPackError';
  }
}

const readJson = async (dir: string, file: string): Promise<unknown> =>
  JSON.parse(await readFile(join(dir, file), 'utf8'));

/**
 * Validates already-read pack files (decoded JSON keyed by file name, e.g. `units.json`). Pure:
 * callers that must control how files are opened (path containment) read them themselves.
 */
export const parseArbioPack = (files: Readonly<Record<string, unknown>>): ArbioPack =>
  Object.fromEntries(
    Object.entries(PACK_FILES).map(([key, { file, schema }]) => {
      const parsed = schema.safeParse(files[file]);
      if (!parsed.success) throw new DataPackError(file, parsed.error.issues);
      return [key, parsed.data] as const;
    }),
  ) as unknown as ArbioPack;

/** Reads and validates every file of the pack. Read-only: never writes to `dir`. */
export const loadArbioPack = async (dir: string): Promise<ArbioPack> => {
  const files = await Promise.all(
    Object.values(PACK_FILES).map(async ({ file }) => [file, await readJson(dir, file)] as const),
  );
  return parseArbioPack(Object.fromEntries(files));
};

export const loadArbioDataSource = async (
  dir: string,
  config: CoreConfig = defaultConfig,
): Promise<ArbioDataSource> => createArbioDataSource(await loadArbioPack(dir), config);
