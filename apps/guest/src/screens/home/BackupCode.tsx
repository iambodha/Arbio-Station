import type { BackupCodes } from '@arbio-station/api-client';
import { Button, StatusDot } from '@arbio-station/ui';
import { useState } from 'react';
import { guestApi } from '../../api/guest';
import { formatDate, useT } from '../../i18n/i18n';
import { useStay } from '../../StayContext';

const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/**
 * Shown once a person approved a backup code (`backupCodeReady`). The code is fetched only on tap
 * and lives in component state: never stored, logged or sent anywhere else.
 */
export function BackupCode({ align = 'center' }: { align?: 'center' | 'start' }) {
  const t = useT();
  const { stay } = useStay();
  const [codes, setCodes] = useState<BackupCodes['codes'] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const show = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    guestApi()
      .backupCode()
      .then(
        (r) => setCodes(r.codes),
        () => setFailed(true),
      )
      .finally(() => setBusy(false));
  };

  return (
    <div className={`flex flex-col items-start gap-3 ${align === 'center' ? 'sm:items-center sm:text-center' : ''}`}>
      <p className="ark-t-display-16 flex items-center gap-2.5">
        <StatusDot tone="lime" halo />
        {t('stay.backup.ready')}
      </p>
      {codes ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {codes.map((c) => (
            <li key={`${c.kind}:${c.resourceId}`} className="flex flex-col">
              <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t(`stay.backup.kind.${c.kind}`)}</span>
              <span className="font-mono text-2xl tracking-widest">{c.code}</span>
              {c.validUntil && (
                <span className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('stay.validUntil', { when: formatDate(c.validUntil, WHEN, stay.unit.timeZone) })}</span>
              )}
            </li>
          ))}
          {codes.length === 0 && <li className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('stay.backup.none')}</li>}
        </ul>
      ) : (
        <Button onClick={show} disabled={busy}>
          {busy ? t('shell.loading') : t('stay.backup.show')}
        </Button>
      )}
      {failed && (
        <p role="alert" className="ark-t-display-14">
          {t('stay.backup.error')}
        </p>
      )}
    </div>
  );
}
