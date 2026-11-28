import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import '../clients/mock/markdownHook'; // side effect: registers the staff Markdown writer when the shell loads
import { clients } from '../clients';
import type { AppNotification } from '../clients/types';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { EmptyState } from '@arbio-station/ui';
import { ErrorState } from '@arbio-station/ui';
import { Loading } from '@arbio-station/ui';

/** Rendered inside the bell Sheet. Tapping an entry marks it read, goes to its link (relative to the stay), then closes. */
export default function NotificationsPanel({ onClose }: { onClose(): void }) {
  const t = useT();
  const { reservationId, stay } = useStay();
  const navigate = useNavigate();
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => { clients.notifications.list(reservationId).then(r => { setFailed(false); setItems(r); }, () => setFailed(true)); }, [reservationId]);
  useEffect(() => { load(); return clients.notifications.subscribe(load); }, [load]);

  if (failed) return <ErrorState onRetry={load} />;
  if (!items) return <Loading />;
  if (!items.length) return <EmptyState title={t('notifications.empty')} />;

  const open = (n: AppNotification) => {
    void clients.notifications.markRead(n.id);
    navigate(`/s/${reservationId}/${n.link.replace(/^\/+/, '')}`);
    onClose();
  };

  return (
    <ul>
      {items.map(n => (
        <li key={n.id} className="border-b border-[var(--ark-divider)] last:border-b-0">
          <button type="button" onClick={() => open(n)} className="ark-focusable block w-full py-4 text-left">
            <span className="ark-t-mono-11uc block text-[var(--ark-text-subtle)]">
              {formatDate(n.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, stay.timeZone)}
              {!n.read && <span className="sr-only"> {t('notifications.unread')}</span>}
            </span>
            <span className={`ark-t-display-16 mt-1 block ${n.read ? '' : 'font-medium'}`}>{n.title}</span>
            <span className="ark-t-display-14 mt-1 block text-[var(--ark-text-subtle)]">{n.body}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
