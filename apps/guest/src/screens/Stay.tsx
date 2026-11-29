import { Divider, ErrorState, Loading } from '@arbio-station/ui';
import { useCallback } from 'react';
import { guestApi } from '../api/guest';
import { useLoad } from '../api/load';
import { stayDay } from '../domain/stay';
import { formatDate, formatDay, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { CopyButton } from '../ui/CopyButton';
import { BackupCode } from './home/BackupCode';

const SUBTLE = 'text-[var(--ark-text-subtle)]';
const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** Door codes from GET /guest/access: only the guest's own, only inside their window. */
function AccessCodes() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const access = useLoad(useCallback(() => guestApi().access(), []), `access:${reservationId}`);
  const tz = stay.unit.timeZone;
  if (access.loading && !access.data) return <Loading />;
  if (access.error != null && !access.data) return <ErrorState message={t('stay.codes.error')} onRetry={access.reload} />;
  const codes = access.data?.codes ?? [];
  if (codes.length === 0) return <p className={`ark-t-display-16 ${SUBTLE}`}>{t('stay.codes.none')}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-4 p-0" aria-label={t('stay.codes.title')}>
      {codes.map((c) => (
        <li key={`${c.label}:${c.validFrom}`} className="flex items-center justify-between gap-4">
          <div>
            <p className={`ark-t-display-14 ${SUBTLE}`}>{c.label}</p>
            <p className="font-mono text-2xl tracking-widest">{c.code}</p>
            <p className={`ark-t-display-14 ${SUBTLE}`}>{t('stay.validFrom', { from: formatDate(c.validFrom, WHEN, tz), until: formatDate(c.validUntil, WHEN, tz) })}</p>
          </div>
          <CopyButton value={c.code} label={c.label} />
        </li>
      ))}
    </ul>
  );
}

export default function Stay() {
  const t = useT();
  const { stay, tickets } = useStay();
  const tz = stay.unit.timeZone;
  const { unit } = stay;
  const day = (v: string, time: string | null) => [formatDay(stayDay(v, tz)), time].filter(Boolean).join(', ');

  const facts: [string, string][] = [
    [t('stay.fact.arrival'), day(stay.stay.checkIn, stay.stay.checkInTime)],
    [t('stay.fact.departure'), day(stay.stay.checkOut, stay.stay.checkOutTime)],
    [t('stay.fact.nights'), String(stay.stay.nights)],
    [t('stay.fact.guests'), String(stay.guest.guests)],
    [t('stay.fact.place'), [unit.name, unit.floor ? t('stay.floor', { n: unit.floor }) : null].filter(Boolean).join(', ')],
    ...(unit.address ? ([[t('stay.fact.address'), `${unit.address}, ${unit.city}`]] as [string, string][]) : []),
  ];

  return (
    <div className="flex flex-col gap-10">
      <h1 className="ark-t-display-40">{t('stay.title')}</h1>

      <dl className="flex flex-col">
        {facts.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5 border-b border-[var(--ark-divider)] py-3 sm:flex-row sm:justify-between sm:gap-6">
            <dt className={`ark-t-display-14 ${SUBTLE}`}>{k}</dt>
            <dd className="ark-t-display-16 sm:text-right">{v}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="getin" className="flex flex-col gap-6">
        <h2 id="getin" className="ark-t-display-24">
          {t('stay.getIn')}
        </h2>
        {unit.checkInSteps.length === 0 ? (
          <p className={`ark-t-display-16 ${SUBTLE}`}>{t('stay.notAvailable')}</p>
        ) : (
          <ol className="m-0 flex list-none flex-col p-0">
            {unit.checkInSteps.map((s, i) => (
              <li key={`${i}:${s}`} className="ark-t-display-16 flex gap-4 border-b border-[var(--ark-divider)] py-4 first:pt-0">
                <span className={`font-mono text-xs ${SUBTLE} mt-1`}>{i + 1}</span>
                {s}
              </li>
            ))}
          </ol>
        )}
        <h3 className="ark-t-display-18">{t('stay.codes.title')}</h3>
        <AccessCodes />
        {tickets.data?.backupCodeReady && <BackupCode align="start" />}
      </section>

      <Divider />
      <section aria-labelledby="wifi" className="flex flex-col gap-4">
        <h2 id="wifi" className="ark-t-display-24">
          {t('stay.wifi')}
        </h2>
        {unit.wifi ? (
          ([
            ['stay.wifi.network', unit.wifi.ssid],
            ['stay.wifi.password', unit.wifi.password],
          ] as const).map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4">
              <div>
                <p className={`ark-t-display-14 ${SUBTLE}`}>{t(k)}</p>
                <p className="font-mono text-base break-all">{v}</p>
              </div>
              <CopyButton value={v} label={t(k)} />
            </div>
          ))
        ) : (
          <p className={`ark-t-display-16 ${SUBTLE}`}>{t('stay.notAvailable')}</p>
        )}
      </section>
    </div>
  );
}
