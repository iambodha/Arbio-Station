import type { GuestNotification } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { guestApi } from '../api/guest';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';

const WHEN: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/**
 * Inside the bell Sheet: GET /guest/notifications, newest first. Opening the panel marks what it
 * shows as read (POST /guest/notifications/read); an entry with a ticket opens that issue.
 */
export default function NotificationsPanel({ onClose }: { onClose(): void }) {
  const t = useT();
  const { reservationId, stay, notifications } = useStay();
  const navigate = useNavigate();
  const items = notifications.data?.notifications ?? null;
  const marked = useRef(new Set<string>());

  useEffect(() => {
    const unread = (items ?? []).filter((n) => !n.read && !marked.current.has(n.id)).map((n) => n.id);
    if (unread.length === 0) return;
    for (const id of unread) marked.current.add(id);
    guestApi()
      .markNotificationsRead(unread)
      .then(
        () => notifications.refresh(),
        () => {
          for (const id of unread) marked.current.delete(id); // try again next time the panel opens
        },
      );
  }, [items, notifications]);

  if (!items) return notifications.loading ? <Loading /> : <ErrorState message={t('notifications.error')} onRetry={() => void notifications.refresh()} />;
  if (items.length === 0) return <EmptyState title={t('notifications.empty')} body={t('notifications.emptyBody')} />;

  const open = (n: GuestNotification) => {
    // Request updates open the request; ticket updates open the issue.
    if (n.id.startsWith('request:')) {
      navigate(`/s/${reservationId}/requests?id=${encodeURIComponent(n.id.split(':').slice(1, -1).join(':'))}`);
      onClose();
      return;
    }
    if (!n.ticketId) return;
    navigate(`/s/${reservationId}/issues/${encodeURIComponent(n.ticketId)}`);
    onClose();
  };
  const sorted = [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return (
    <ul>
      {sorted.map((n) => {
        const body = (
          <>
            <span className="ark-t-mono-11uc block text-[var(--ark-text-subtle)]">
              {formatDate(n.at, WHEN, stay.unit.timeZone)} · {t(`notifications.kind.${n.kind}`)}
              {!n.read && <span className="sr-only"> {t('notifications.unread')}</span>}
            </span>
            <span className={`ark-t-display-16 mt-1 block ${n.read ? '' : 'font-medium'}`}>{n.text}</span>
          </>
        );
        return (
          <li key={n.id} className="border-b border-[var(--ark-divider)] last:border-b-0">
            {n.ticketId || n.id.startsWith('request:') ? (
              <button type="button" onClick={() => open(n)} className="ark-focusable block w-full py-4 text-left">
                {body}
              </button>
            ) : (
              <div className="py-4">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
