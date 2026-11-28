import { useEffect, useState, type ReactNode } from 'react';
import { useStay } from '../StayContext';
import { clients } from '../clients';
import type { DeviceStatus } from '../clients/types';
import { now } from '../domain/clock';
import { formatDate, useT } from '../i18n/i18n';
import { DemoTag } from '../ui/DemoTag';
import { Divider } from '@arbio-station/ui';
import { EmptyState } from '@arbio-station/ui';
import { ErrorState } from '@arbio-station/ui';
import { Loading } from '@arbio-station/ui';
import { StatusDot } from '@arbio-station/ui';
import { deviceReadings } from './station/deviceReadings';

const timeIn = (timeZone: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(now()); // "HH:MM"

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="flex flex-col gap-1 py-4 sm:flex-row sm:gap-6">
        <dt className="ark-t-mono-11uc shrink-0 pt-1 text-[var(--ark-text-subtle)] sm:w-36">{label}</dt>
        <dd className="ark-t-display-16 m-0">{children}</dd>
      </div>
      <Divider />
    </>
  );
}

/** Station device panel: mock readings (tagged Demo) and a plain list of what is and isn't recorded. */
export default function Device() {
  const t = useT();
  const { stay } = useStay();
  const [status, setStatus] = useState<DeviceStatus | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let gone = false;
    setFailed(false);
    clients.device.getStatus(stay.unitId).then(s => { if (!gone) setStatus(s); }, () => { if (!gone) setFailed(true); });
    return () => { gone = true; };
  }, [stay.unitId, attempt]);

  const title = <h1 className="ark-t-display-40">{t('device.title')} <DemoTag /></h1>;
  if (failed) return <div>{title}<div className="mt-10"><ErrorState onRetry={() => setAttempt(a => a + 1)} /></div></div>;
  if (status === undefined) return <div>{title}<div className="mt-10"><Loading /></div></div>;
  if (status === null) return <div>{title}<div className="mt-10"><EmptyState title={t('device.none')} /></div></div>;

  const time = (iso: string) => formatDate(iso, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, stay.timeZone);
  const r = deviceReadings(status, timeIn(stay.timeZone));
  const missing = <span className="text-[var(--ark-text-subtle)]">{t('device.notAttached')}</span>;

  return (
    <div>
      {title}
      <dl className="m-0 mt-10">
        <Divider />
        <Row label={t('device.status')}>
          <span className="inline-flex items-center gap-2">
            <StatusDot tone={status.online ? 'ink' : 'ring'} />
            {status.online ? t('device.online') : t('device.offline')} · {status.micMuted ? t('device.mic.muted') : t('device.mic.on')}
          </span>
          <span className="ark-t-display-14 block text-[var(--ark-text-subtle)]">{t('device.lastSeen', { time: time(status.lastSeenAt) })}</span>
        </Row>
        <Row label={t('device.temperature')}>
          {r.temperature ?? missing}
        </Row>
        <Row label={t('device.humidity')}>
          {r.humidity ?? missing}
        </Row>
        {r.loudness && (
          <Row label={t('device.loudness')}>
            {r.loudness}
            {r.quietNudge && <span className="ark-t-display-14 block text-[var(--ark-text-subtle)]">{r.quietNudge}</span>}
          </Row>
        )}
        {status.backupKey && (
          <Row label={t('device.backupKey')}>{t(`device.key.${status.backupKey.state}`, { time: time(status.backupKey.at) })}</Row>
        )}
      </dl>

      <h2 className="ark-t-display-20 mt-14">{t('device.records.title')}</h2>
      <div className="mt-6 grid gap-8 sm:grid-cols-2">
        {(['does', 'doesnt'] as const).map(k => (
          <section key={k}>
            <h3 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t(`device.records.${k}`)}</h3>
            <ul className="ark-t-display-16 m-0 mt-3 flex list-none flex-col gap-2 p-0">
              {[1, 2, 3].map(i => <li key={i}>{t(`device.records.${k}.${i}`)}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
