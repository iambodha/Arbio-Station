import { useState } from 'react';
import { now } from '../../domain/clock';
import { upcomingCodeChanges } from '../../domain/codes';
import { formatDate, useT } from '../../i18n/i18n';
import { useStay } from '../../StayContext';
import { StatusDot } from '../../ui/StatusDot';

export const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** Amber line: "Your {door} code changes {when}. New code: ••••" (tap to reveal). Renders nothing when no code changes within 24 h. */
export function CodeChangeAlert({ className = '' }: { className?: string }) {
  const t = useT();
  const { stay } = useStay();
  const [shown, setShown] = useState<string | null>(null);
  // GuestStay never carries access codes; delivery changes must come from the server.
  const changes = upcomingCodeChanges([], now());
  if (changes.length === 0) return null;

  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      {changes.map(c => {
        const key = `${c.lockId}@${c.at}`;
        const open = shown === key;
        return (
          <p key={key} className="ark-t-display-14 flex items-start gap-2.5 text-[var(--ark-text-default)]">
            <StatusDot tone="amber" halo className="mt-[7px]" />
            <span>
              {t(`stay.alert.${c.kind}`, { door: c.accessPoint, when: formatDate(c.at, WHEN, stay.timeZone) })}
              {c.newCode && (
                <>
                  {' '}{t('stay.alert.new')}{' '}
                  <button
                    type="button" aria-pressed={open} aria-label={open ? t('stay.hide') : t('stay.reveal')}
                    onClick={() => setShown(open ? null : key)}
                    className="ark-focusable rounded-sm font-mono underline decoration-dotted underline-offset-4"
                  >
                    {open ? c.newCode : '••••'}
                  </button>
                </>
              )}
            </span>
          </p>
        );
      })}
    </div>
  );
}
