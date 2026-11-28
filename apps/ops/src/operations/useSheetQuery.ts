import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import type { CaseQuery } from '../types';
import { parseQuery, serializeQuery } from './query';

/** URL-backed sheet query. Unknown params fall back to defaults (parseQuery). */
export function useSheetQuery(): [CaseQuery, (patch: Partial<CaseQuery>) => void] {
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => parseQuery(params), [params]);
  const update = useCallback(
    (patch: Partial<CaseQuery>) => setParams(serializeQuery({ ...parseQuery(params), ...patch }), { replace: true }),
    [params, setParams],
  );
  return [query, update];
}
