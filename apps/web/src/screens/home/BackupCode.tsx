import type { GuestBackupCodeRelease } from '@arbio-station/contracts';
import { useRef, useState } from 'react';
import { isNotImplemented, isOutcomeUnknown, isPolicyDenied } from '../../guest-api/errors';
import { revealBackupCode } from '../../guest-api/guest';
import { newIdempotencyKey } from '../../guest-api/ids';
import { formatDate, useT } from '../../i18n/i18n';
import { useStay } from '../../StayContext';
import { Button } from '../../ui/Button';
import { CopyButton } from '../../ui/CopyButton';

const WHEN: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
type State =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'shown'; release: GuestBackupCodeRelease }
  | { kind: 'denied' }
  | { kind: 'not_available' }
  | { kind: 'error' };

/**
 * The policy-gated backup-code reveal. The response is the only place an access code exists in
 * this app: component state only, never the shared query cache, storage, logs or events.
 */
export function BackupCode() {
  const t = useT();
  const { stay } = useStay();
  const key = useRef<string | null>(null);
  const [state, setState] = useState<State>({ kind: 'idle' });

  const show = () => {
    if (state.kind === 'busy') return;
    key.current ??= newIdempotencyKey();
    setState({ kind: 'busy' });
    revealBackupCode(key.current).then(
      (release) => {
        key.current = null;
        setState({ kind: 'shown', release });
      },
      (e: unknown) => {
        if (isPolicyDenied(e)) {
          key.current = null;
          setState({ kind: 'denied' });
        } else if (isNotImplemented(e)) {
          key.current = null;
          setState({ kind: 'not_available' });
        } else {
          // Unknown outcomes are safe to retry with the same key: the reveal does not change state.
          if (!isOutcomeUnknown(e)) key.current = null;
          setState({ kind: 'error' });
        }
      },
    );
  };

  if (state.kind === 'shown') {
    return (
      <div className="flex flex-col gap-4">
        <ul className="m-0 flex list-none flex-col gap-4 p-0" aria-label={t('stay.backup.title')}>
          {state.release.codes.map((c) => {
            const when = c.validUntil
              ? t('stay.backup.validUntil', { when: formatDate(c.validUntil, WHEN, stay.timeZone) })
              : c.validFrom
                ? t('stay.backup.validFrom', { when: formatDate(c.validFrom, WHEN, stay.timeZone) })
                : null;
            return (
              <li key={`${c.kind}:${c.label}`} className="flex items-center justify-between gap-4">
                <div>
                  <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{c.label || t(`stay.backup.kind.${c.kind}`)}</p>
                  <p className="font-mono text-2xl tracking-widest">{c.code}</p>
                  {when && <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{when}</p>}
                </div>
                <CopyButton value={c.code} label={c.label || t(`stay.backup.kind.${c.kind}`)} />
              </li>
            );
          })}
        </ul>
        <div>
          <Button variant="outline" onClick={() => setState({ kind: 'idle' })}>{t('stay.backup.hide')}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('stay.backup.intro')}</p>
      <div>
        <Button variant="outline" onClick={show} disabled={state.kind === 'busy'}>
          {state.kind === 'busy' ? t('stay.backup.showing') : t('stay.backup.show')}
        </Button>
      </div>
      {state.kind !== 'idle' && state.kind !== 'busy' && (
        <p role="alert" className="ark-t-display-14">
          {t(
            state.kind === 'denied'
              ? 'stay.backup.denied'
              : state.kind === 'not_available'
                ? 'stay.backup.notYet'
                : 'stay.backup.error',
          )}
        </p>
      )}
    </div>
  );
}
