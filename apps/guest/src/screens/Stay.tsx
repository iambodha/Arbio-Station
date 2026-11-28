import { useState } from 'react';
import { now } from '../domain/clock';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Divider } from '../ui/Divider';
import type { AccessCodeView } from '../domain/types';
import { CodeChangeAlert, WHEN } from './home/CodeChangeAlert';
import { useAccessCodes } from './home/useAccessCodes';

function CopyButton({ value }: { value: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => undefined);
  };
  return (
    <button type="button" onClick={copy} className="ark-focusable ark-t-display-14 rounded-sm underline underline-offset-4 decoration-[var(--ark-divider-strong)] hover:decoration-current">
      <span aria-live="polite">{done ? t('stay.copied') : t('stay.copy')}</span>
    </button>
  );
}

const SUBTLE = 'text-[var(--ark-text-subtle)]';

export default function Stay() {
  const t = useT();
  const { stay } = useStay();
  const tz = stay.timeZone;
  const day: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
  const g = stay.guests;
  const t0 = now().getTime();

  const facts: [string, string][] = [
    [t('stay.fact.arrival'), `${formatDate(stay.arrival, day, tz)}, ${stay.checkInTime}`],
    [t('stay.fact.departure'), `${formatDate(stay.departure, day, tz)}, ${stay.checkOutTime}`],
    [t('stay.fact.guests'), (['adults', 'children', 'infants', 'pets'] as const).filter(k => g[k] > 0).map(k => t(`stay.guests.${k}`, { n: g[k] })).join(', ')],
    [t('stay.fact.place'), [stay.unitName, stay.floor !== null ? t('stay.floor', { n: stay.floor }) : null].filter(Boolean).join(', ')],
    [t('stay.fact.channel'), stay.channel],
  ];

  const codes = useAccessCodes();
  const codesFor = (lockId: string | null) =>
    lockId ? codes.filter(c => c.lockId === lockId).sort((a, b) => Date.parse(a.validFrom) - Date.parse(b.validFrom)) : [];
  // Codes whose lock no check-in step points at still get shown, labelled with the door.
  const stepLocks = new Set(stay.checkInSteps.map(s => s.lockId));
  const loose = [...new Map(codes.filter(c => !stepLocks.has(c.lockId)).map(c => [c.lockId, c.accessPoint])).entries()];
  const codeRow = (c: AccessCodeView) => {
    const ended = Date.parse(c.validUntil) <= t0;
    const future = Date.parse(c.validFrom) > t0;
    return (
      <div key={c.validFrom + c.code} className={`mt-1 flex items-center justify-between gap-4 ${ended ? 'opacity-50' : ''}`}>
        <div>
          <p className="font-mono text-2xl tracking-widest">{c.code}</p>
          <p className={`ark-t-display-14 ${SUBTLE}`}>
            {ended ? t('stay.expired', { when: formatDate(c.validUntil, WHEN, tz) })
              : future ? t('stay.validFrom', { from: formatDate(c.validFrom, WHEN, tz), until: formatDate(c.validUntil, WHEN, tz) })
              : t('stay.validUntil', { when: formatDate(c.validUntil, WHEN, tz) })}
          </p>
        </div>
        {!ended && <CopyButton value={c.code} />}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-10">
      <h1 className="ark-t-display-40">{t('stay.title')}</h1>
      <CodeChangeAlert />

      <dl className="flex flex-col">
        {facts.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5 border-b border-[var(--ark-divider)] py-3 sm:flex-row sm:justify-between sm:gap-6">
            <dt className={`ark-t-display-14 ${SUBTLE}`}>{k}</dt>
            <dd className="ark-t-display-16 sm:text-right">{v}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="getin" className="flex flex-col gap-6">
        <h2 id="getin" className="ark-t-display-24">{t('stay.getIn')}</h2>
        {stay.checkInSteps.length === 0 && <p className={`ark-t-display-16 ${SUBTLE}`}>{t('stay.notAvailable')}</p>}
        <ol className="flex flex-col">
          {[...stay.checkInSteps].sort((a, b) => a.order - b.order).map((s, i) => {
            return (
              <li key={s.id} className="flex flex-col gap-2 border-b border-[var(--ark-divider)] py-5 first:pt-0">
                <p className="ark-t-display-16 font-medium"><span className={`font-mono text-xs ${SUBTLE}`}>{i + 1}</span>{'  '}{s.name}</p>
                {s.instructions.map(line => <p key={line} className={`ark-t-display-14 ${SUBTLE}`}>{line}</p>)}
                {codesFor(s.lockId).map(codeRow)}
              </li>
            );
          })}
        </ol>
        {loose.map(([lockId, door]) => (
          <div key={lockId} className="flex flex-col gap-2">
            <p className="ark-t-display-16 font-medium">{door}</p>
            {codesFor(lockId).map(codeRow)}
          </div>
        ))}
      </section>

      <Divider />
      <section aria-labelledby="wifi" className="flex flex-col gap-4">
        <h2 id="wifi" className="ark-t-display-24">{t('stay.wifi')}</h2>
        {stay.wifi ? (
          <>
            {([['stay.wifi.network', stay.wifi.ssid], ['stay.wifi.password', stay.wifi.password]] as const).map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-4">
                <div><p className={`ark-t-display-14 ${SUBTLE}`}>{t(k)}</p><p className="font-mono text-base break-all">{v}</p></div>
                <CopyButton value={v} />
              </div>
            ))}
            {stay.wifi.routerLocation && <p className={`ark-t-display-14 ${SUBTLE}`}>{t('stay.wifi.router', { where: stay.wifi.routerLocation })}</p>}
          </>
        ) : <p className={`ark-t-display-16 ${SUBTLE}`}>{t('stay.notAvailable')}</p>}
      </section>
    </div>
  );
}
