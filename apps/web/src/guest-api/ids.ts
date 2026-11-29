import { useCallback, useMemo, useRef } from 'react';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

function randomBody(length: number): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET.charAt(b % ALPHABET.length);
  return out;
}

/** A client-minted turn id (`trn_` + 26 of [0-9a-z]); stable across retries of the same turn. */
export const newTurnId = (): string => `trn_${randomBody(26)}`;

/** An Idempotency-Key for one user intent (matches [A-Za-z0-9_.:-]{8,128}). */
export const newIdempotencyKey = (): string => `web_${randomBody(32)}`;

/** Conversation turns use `<turnId>:<revision>` as their Idempotency-Key. */
export const turnKey = (turnId: string, revision: number): string => `${turnId}:${revision}`;

/**
 * One Idempotency-Key per user intent: the same `fingerprint` (what the guest asked for) keeps its
 * key, so a retry after a timeout replays instead of creating a second command. A new fingerprint,
 * or `reset()` after success, starts a new intent.
 */
export function useIdempotencyKey(): { keyFor(fingerprint: string): string; reset(): void } {
  const ref = useRef<{ fingerprint: string; key: string } | null>(null);
  const keyFor = useCallback((fingerprint: string) => {
    if (ref.current?.fingerprint !== fingerprint) ref.current = { fingerprint, key: newIdempotencyKey() };
    return ref.current.key;
  }, []);
  const reset = useCallback(() => {
    ref.current = null;
  }, []);
  return useMemo(() => ({ keyFor, reset }), [keyFor, reset]);
}
