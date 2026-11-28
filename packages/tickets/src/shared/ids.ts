/**
 * Id generation is injected so that replays and tests are deterministic.
 * Ids follow Arbio's convention: prefix + 12 hex characters (like unt-a80ad179fd0b).
 */
/** cas case, tsk subticket, act action, nte note, cns owner consent, hnd handover, pro proposal, dec decision, sug rule suggestion, aut autonomy suggestion. */
export type IdPrefix =
  | 'cas'
  | 'tsk'
  | 'act'
  | 'nte'
  | 'cns'
  | 'hnd'
  | 'pro'
  | 'dec'
  | 'sug'
  | 'aut';

export interface IdGenerator {
  next(prefix: IdPrefix): string;
}

/** Deterministic: cas-000000000001, cas-000000000002, ... (one counter per prefix). */
export class SequentialIdGenerator implements IdGenerator {
  readonly #counters = new Map<IdPrefix, number>();

  next(prefix: IdPrefix): string {
    const n = (this.#counters.get(prefix) ?? 0) + 1;
    this.#counters.set(prefix, n);
    return `${prefix}-${n.toString(16).padStart(12, '0')}`;
  }
}

/** For production use: 48 random bits per id. */
export const randomIdGenerator: IdGenerator = {
  next(prefix: IdPrefix): string {
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  },
};
