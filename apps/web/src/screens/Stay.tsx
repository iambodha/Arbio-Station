import type { GuestStay } from '@arbio-station/contracts';
import { formatDay, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { CopyButton } from '../ui/CopyButton';
import { Divider } from '../ui/Divider';
import { renderInlineMarkdown } from '../ui/InlineMarkdown';
import { BackupCode } from './home/BackupCode';

const SUBTLE = 'text-[var(--ark-text-subtle)]';

/** Show the backup-code reveal section whenever delivery is backup_code_reveal OR a backup code is available. */
export function shouldShowBackupCode(access: GuestStay['access']): boolean {
  return access.codeDelivery === 'backup_code_reveal' || access.backupCodeAvailable;
}

/** Dedicated empty-state copy for Wi-Fi by stay stage (never check-in step copy). */
export function wifiEmptyMessageKey(stage: GuestStay['stage']): string {
  if (stage === 'pre_arrival') return 'stay.wifi.later';
  if (stage === 'post_stay') return 'stay.wifi.ended';
  return 'stay.wifi.none';
}

/** Stay facts, check-in steps, access delivery and Wi-Fi from GET /v1/guest/stay. No door codes here. */
export default function Stay() {
  const t = useT();
  const { stay } = useStay();
  const facts: [string, string][] = [
    [t('stay.fact.arrival'), `${formatDay(stay.checkIn.date)}, ${stay.checkIn.time}`],
    [t('stay.fact.departure'), `${formatDay(stay.checkOut.date)}, ${stay.checkOut.time}`],
    [t('stay.fact.place'), [stay.unit.name, stay.unit.floorInfo].filter(Boolean).join(', ')],
    [t('stay.fact.property'), stay.property.name],
    ...(stay.property.addressLine ? [[t('stay.fact.address'), [stay.property.addressLine, stay.property.city].filter(Boolean).join(', ')] as [string, string]] : []),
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
        <h2 id="getin" className="ark-t-display-24">{t('stay.getIn')}</h2>
        {stay.checkInSteps.length === 0 ? (
          <p className={`ark-t-display-16 ${SUBTLE}`}>{t('stay.steps.none')}</p>
        ) : (
          <ol className="m-0 flex list-none flex-col p-0">
            {stay.checkInSteps.map((s) => (
              <li key={s.order} className="flex gap-4 border-b border-[var(--ark-divider)] py-4 first:pt-0">
                <span className={`font-mono text-xs ${SUBTLE} mt-1`}>{s.order}</span>
                <div>
                  <p className="ark-t-display-16 font-medium">{renderInlineMarkdown(s.title)}</p>
                  {s.instructions.split('\n').filter(Boolean).map((line, i) => (
                    <p key={`${i}:${line}`} className={`ark-t-display-14 ${SUBTLE}`}>{renderInlineMarkdown(line)}</p>
                  ))}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="access" className="flex flex-col gap-4">
        <h2 id="access" className="ark-t-display-24">{t('stay.access.title')}</h2>
        <p className="ark-t-display-16">{t(`stay.access.method.${stay.access.method}`)}</p>
        <p className={`ark-t-display-14 ${SUBTLE}`}>{t(`stay.access.delivery.${stay.access.codeDelivery}`)}</p>
        {shouldShowBackupCode(stay.access) && <BackupCode />}
      </section>

      <Divider />
      <section aria-labelledby="wifi" className="flex flex-col gap-4">
        <h2 id="wifi" className="ark-t-display-24">{t('stay.wifi')}</h2>
        {stay.wifi ? (
          ([
            ['stay.wifi.network', stay.wifi.networkName],
            ['stay.wifi.password', stay.wifi.password],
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
          <p className={`ark-t-display-16 ${SUBTLE}`}>{t(wifiEmptyMessageKey(stay.stage))}</p>
        )}
      </section>
    </div>
  );
}
