import { randomBytes } from 'node:crypto';

/** Station-minted ids: `<prefix>_` + 26 chars of [0-9a-z] (ADR 0005). */
export type IdGen = (prefix: string) => string;

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export const randomIds: IdGen = (prefix) => {
  const bytes = randomBytes(26);
  let body = '';
  for (const b of bytes) body += ALPHABET[b % 36];
  return `${prefix}_${body}`;
};

/** Deterministic ids for tests: run_0000000001, evt_0000000002, ... (one counter per prefix). */
export const sequentialIds = (): IdGen => {
  const counters = new Map<string, number>();
  return (prefix) => {
    const n = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, n);
    return `${prefix}_${String(n).padStart(10, '0')}`;
  };
};
