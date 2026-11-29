import { useEffect, useMemo, useState } from 'react';
import type { StaffDirectory } from '@arbio-station/api-client';
import type { BuildingView } from '@arbio-station/tickets';
import { staff } from '../api';

/** Small, rarely changing lists shared by many screens: loaded once per sign-in, retried on failure. */
function cached<V>(load: () => Promise<V>) {
  let promise: Promise<V> | null = null;
  return {
    get(): Promise<V> {
      promise ??= load().catch((e: unknown) => {
        promise = null;
        throw e;
      });
      return promise;
    },
    clear() {
      promise = null;
    },
  };
}

const directory = cached(() => staff().directory());
const buildings = cached(() => staff().buildings().then((r) => r.buildings));

export const clearCaches = (): void => {
  directory.clear();
  buildings.clear();
};

function useCached<V>(c: { get(): Promise<V> }): { data: V | null; error: unknown; retry(): void } {
  const [data, setData] = useState<V | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    c.get().then(
      (d) => live && (setData(d), setError(null)),
      (e: unknown) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [c, n]);
  return { data, error, retry: () => setN((x) => x + 1) };
}

export function useDirectory() {
  const r = useCached<StaffDirectory>(directory);
  const names = useMemo(() => new Map((r.data?.staff ?? []).map((s) => [s.staffId, s.name])), [r.data]);
  return { ...r, names };
}

export const useBuildingList = () => useCached<BuildingView[]>(buildings);
