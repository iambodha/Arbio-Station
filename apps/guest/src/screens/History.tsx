import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { clients } from '../clients';
import type { HistoryEntry } from '../clients/types';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { EmptyState } from '@arbio-station/ui';
import { ErrorState } from '@arbio-station/ui';
import { Loading } from '@arbio-station/ui';

const FILTERS = [
  { id: 'all', types: null },
  { id: 'issues', types: ['issue'] },
  { id: 'requests', types: ['request'] },
  { id: 'codes', types: ['code'] },
  { id: 'notices', types: ['notice'] },
  { id: 'conversations', types: ['conversation'] },
] as const;

export default function History() {
  const t = useT();
  const { reservationId, stay } = useStay();
  const [rows, setRows] = useState<HistoryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');

  useEffect(() => {
    let live = true;
    clients.history.list(reservationId).then(r => live && setRows(r), () => live && setFailed(true));
    return () => { live = false; };
  }, [reservationId]);

  const types = FILTERS.find(f => f.id === filter)!.types as readonly string[] | null;
  const shown = rows && (types ? rows.filter(r => types.includes(r.type)) : rows); // client already sorts newest first

  return (
    <div>
      <h1 className="ark-t-display-40">{t('history.title')}</h1>
      <div className="mt-8 flex flex-wrap gap-x-5 gap-y-2" role="group" aria-label={t('history.filter')}>
        {FILTERS.map(f => (
          <button
            key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
            className={`ark-t-mono-11uc ark-focusable pb-1 ${filter === f.id ? 'border-b border-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}
          >
            {t(`history.filter.${f.id}`)}
          </button>
        ))}
      </div>
      <div className="mt-6">
        {failed ? <ErrorState onRetry={() => { setFailed(false); location.reload(); }} />
          : !shown ? <Loading />
          : !shown.length ? <EmptyState title={t('history.empty')} />
          : (
            <ul>
              {shown.map(e => {
                const body = (
                  <>
                    <span className="ark-t-mono-11uc block text-[var(--ark-text-subtle)]">
                      {formatDate(e.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, stay.timeZone)}
                    </span>
                    <span className="ark-t-display-18 mt-1 block">{e.title}</span>
                    {e.detail && <span className="ark-t-display-14 mt-1 block text-[var(--ark-text-subtle)]">{e.detail}</span>}
                  </>
                );
                return (
                  <li key={e.id} className="border-b border-[var(--ark-divider)] last:border-b-0">
                    {e.link
                      ? <Link to={`/s/${reservationId}/${e.link.replace(/^\/+/, '')}`} className="ark-focusable block py-4">{body}</Link>
                      : <div className="py-4">{body}</div>}
                  </li>
                );
              })}
            </ul>
          )}
      </div>
    </div>
  );
}
