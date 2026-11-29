import type { GuestCaseDetail } from '@arbio-station/contracts';
import type { ReactNode } from 'react';
import { formatDate, useT } from '../i18n/i18n';
import { StatusDot } from './StatusDot';

const DOT = { done: 'ink', current: 'amber', upcoming: 'ring' } as const;
const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/**
 * Approved design "V": the stages exactly as the server sent them (label, state, time), in order;
 * the lime answer sits under the current stage. No client-side stage reconstruction.
 */
export function StageList({ stages, timeZone, answer }: { stages: GuestCaseDetail['stages']; timeZone: string; answer?: ReactNode }) {
  const t = useT();
  const hasCurrent = stages.some((s) => s.state === 'current');
  return (
    <>
      <ol aria-label={t('issues.stages')} className="relative m-0 list-none p-0 pl-[26px]">
        <span aria-hidden className="absolute top-2 bottom-2 left-[5px] w-[1.5px] bg-[var(--ark-divider)]" />
        {stages.map((s) => (
          <li key={s.key} aria-current={s.state === 'current' ? 'step' : undefined} className="relative pb-4 last:pb-0">
            <StatusDot tone={DOT[s.state]} halo={s.state === 'current'} size={11} className="absolute top-[6px] -left-[26px]" />
            <p className={`ark-t-display-16 ${s.state === 'upcoming' ? 'text-[var(--ark-text-subtle)] opacity-70' : ''} ${s.state === 'current' ? 'font-medium' : ''}`}>
              {s.label}
            </p>
            {s.at && (
              <p className="ark-t-display-14 mt-0.5 text-[var(--ark-text-subtle)]">
                <time dateTime={s.at}>{formatDate(s.at, WHEN, timeZone)}</time>
              </p>
            )}
            {s.state === 'current' && answer && <div className="mt-3">{answer}</div>}
          </li>
        ))}
      </ol>
      {!hasCurrent && answer && <div className="mt-4">{answer}</div>}
    </>
  );
}
