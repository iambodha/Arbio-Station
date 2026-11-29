import type { GuestNotification } from '@arbio-station/contracts';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { markNotificationRead } from '../guest-api/guest';
import { newIdempotencyKey } from '../guest-api/ids';
import { guestCache, KEYS, useNotificationsQuery } from '../guest-api/queries';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';

const WHEN: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/**
 * Marks each unread notification once per `marked` Set, avoiding duplicate POST bursts when
 * StrictMode or per-item cache updates re-run the effect while other requests are in flight.
 */
export function markUnreadNotificationsOnce(
  items: readonly GuestNotification[] | null,
  marked: Set<string>,
  keys: Map<string, string>,
  markRead: (id: string, idempotencyKey: string) => Promise<unknown> = markNotificationRead,
): void {
  const unread = (items ?? []).filter((n) => !n.readAt && !marked.has(n.id));
  if (unread.length === 0) return;
  for (const n of unread) {
    marked.add(n.id);
    const idempotencyKey = keys.get(n.id) ?? newIdempotencyKey();
    keys.set(n.id, idempotencyKey);
    markRead(n.id, idempotencyKey).then(
      () => {
        keys.delete(n.id);
        const current = guestCache.get<GuestNotification[]>(KEYS.notifications).data;
        if (current) {
          guestCache.setData(
            KEYS.notifications,
            current.map((x) => (x.id === n.id ? { ...x, readAt: x.readAt ?? new Date().toISOString() } : x)),
          );
        }
      },
      () => {
        // Stay eligible for retry on the next poll or panel open, reusing the same idempotencyKey.
        marked.delete(n.id);
      },
    );
  }
}

/**
 * Inside the bell sheet: GET /v1/guest/notifications, newest first. Opening the panel marks what it
 * shows as read (one POST per notification, each with its own stable key). An entry with a case
 * opens exactly that issue.
 */
export default function NotificationsPanel({ onClose }: { onClose(): void }) {
  const t = useT();
  const { reservationId, stay } = useStay();
  const navigate = useNavigate();
  const query = useNotificationsQuery();
  const items = query.data ?? null;
  const marked = useRef<Set<string>>(new Set());
  const keys = useRef(new Map<string, string>());

  useEffect(() => {
    markUnreadNotificationsOnce(items, marked.current, keys.current);
  }, [items]);

  if (!items) return query.loading ? <Loading /> : <ErrorState message={t('notifications.error')} onRetry={() => void query.refresh()} />;
  if (items.length === 0) return <EmptyState title={t('notifications.empty')} body={t('notifications.emptyBody')} />;

  const open = (n: GuestNotification) => {
    if (!n.caseId) return;
    navigate(`/s/${encodeURIComponent(reservationId)}/issues/${encodeURIComponent(n.caseId)}`);
    onClose();
  };
  const sorted = [...items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  return (
    <ul className="m-0 list-none p-0">
      {sorted.map((n) => {
        const body = (
          <>
            <span className="font-mono text-[11px] uppercase tracking-wider block text-[var(--ark-text-subtle)]">
              {formatDate(n.createdAt, WHEN, stay.timeZone)} · {t(`notifications.kind.${n.kind}`)}
              {!n.readAt && <span className="sr-only"> {t('notifications.unread')}</span>}
            </span>
            <span className={`block text-base mt-1 ${n.readAt ? '' : 'font-medium'}`}>{n.title}</span>
            {n.body && <span className="block text-sm mt-1 text-[var(--ark-text-subtle)]">{n.body}</span>}
          </>
        );
        return (
          <li key={n.id} className="border-b border-[var(--ark-divider)] last:border-b-0">
            {n.caseId ? (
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
