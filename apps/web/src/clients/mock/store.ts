type Storage_ = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const registry = new Set<() => void>();

const defaultStorage = (): Storage_ | undefined => {
  try { return typeof localStorage !== 'undefined' ? localStorage : undefined; } catch { return undefined; }
};

/** Persistent mock state. Falls back to memory when storage is missing or blocked (tests, private mode). */
export function createStore<T>(key: string, seed: () => T, storage: Storage_ | undefined = defaultStorage()) {
  let mem: T | undefined;
  const read = (): T => {
    if (mem !== undefined) return mem;
    try {
      const s = storage?.getItem(key);
      const v = s ? (JSON.parse(s) as T | null) : null;
      if (v !== null) return (mem = v);
    } catch { /* corrupt or blocked: reseed */ }
    return (mem = seed());
  };
  const reset = () => { mem = undefined; try { storage?.removeItem(key); } catch { /* ignore */ } };
  registry.add(reset);
  return {
    get: read,
    set(v: T) { mem = v; try { storage?.setItem(key, JSON.stringify(v)); } catch { /* ignore */ } },
    reset,
  };
}

/** Reseed every store created so far. */
export const resetAllStores = () => registry.forEach(r => r());

// ponytail: fake latency so loading states are visible
export const latency = () => new Promise<void>(r => setTimeout(r, 250));
