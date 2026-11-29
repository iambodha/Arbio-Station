import type { GuestRequest } from '@arbio-station/api-client';
import { StatusDot, TextLink } from '@arbio-station/ui';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { REQUEST_TONE } from './requestTone';

const FINAL: readonly GuestRequest['status'][] = ['approved', 'declined', 'done'];

/**
 * In-app notice when one of the guest's requests changes while the app is open (confirmed,
 * not possible, done). The bell keeps the same update (GET /guest/notifications).
 */
export function RequestToast() {
  const t = useT();
  const { reservationId, requests, notifications } = useStay();
  const seen = useRef<Map<string, GuestRequest['status']> | null>(null);
  const [shown, setShown] = useState<GuestRequest | null>(null);

  useEffect(() => {
    const list = requests.data?.requests;
    if (!list) return;
    const before = seen.current;
    seen.current = new Map(list.map((r) => [r.requestId, r.status]));
    if (!before) return; // first load: nothing changed while we watched
    const changed = list.find((r) => FINAL.includes(r.status) && before.get(r.requestId) !== r.status);
    if (changed) {
      setShown(changed);
      void notifications.refresh();
    }
  }, [requests.data, notifications]);

  useEffect(() => {
    if (!shown) return;
    const id = window.setTimeout(() => setShown(null), 12_000);
    return () => window.clearTimeout(id);
  }, [shown]);

  if (!shown) return null;
  return (
    <div role="status" className="fixed inset-x-0 bottom-24 z-30 flex justify-center px-4 sm:bottom-8">
      <div className="flex w-full max-w-[520px] items-start gap-3 rounded-2xl border border-[var(--ark-divider)] bg-[var(--ark-background)] px-5 py-4 shadow-[0_8px_30px_color-mix(in_srgb,var(--ark-dark-100)_12%,transparent)]">
        <StatusDot tone={REQUEST_TONE[shown.status]} size={9} className="mt-[7px]" />
        <div className="flex flex-1 flex-col gap-1">
          <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('requests.toast')}</span>
          <span className="ark-t-display-16">
            {shown.title ?? t(`requests.kind.${shown.kind}`)}: {shown.statusText ?? t(`requests.status.${shown.status}`)}
          </span>
          <span className="ark-t-display-14">
            <TextLink to={`/s/${reservationId}/requests?id=${encodeURIComponent(shown.requestId)}`} onClick={() => setShown(null)}>
              {t('requests.home.see')}
            </TextLink>
          </span>
        </div>
        <button type="button" onClick={() => setShown(null)} aria-label={t('requests.done')} className="ark-focusable -mt-1 -mr-2 rounded-full p-2">
          <X size={18} strokeWidth={1.5} aria-hidden />
        </button>
      </div>
    </div>
  );
}
