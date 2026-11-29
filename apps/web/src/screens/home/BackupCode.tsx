import type { GuestBackupCodeRelease, GuestStay } from '@arbio-station/contracts';
import { useRef, useState } from 'react';
import { GuestApiError, isForbidden, isNotImplemented, isOutcomeUnknown, isPolicyDenied, isRateLimited } from '../../guest-api/errors';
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
  | { kind: 'failed'; messageKey: string };

/** Maps backup-code reveal errors (403 window/approval/conflict/forbidden, 429 rate limit, 501, 5xx) to i18n keys. */
export function backupCodeErrorKey(e: unknown, stage?: GuestStay['stage']): string {
  if (isNotImplemented(e)) return 'stay.backup.notYet';
  if (isRateLimited(e)) return 'stay.backup.rateLimited';
  if (isForbidden(e) || isPolicyDenied(e)) {
    const type = e instanceof GuestApiError ? e.type : '';
    const detail = e instanceof GuestApiError ? (e.detail ?? '') : '';
    if (type === 'backup_code_window_closed' || /window|arrival|check-in|check-out/i.test(detail)) {
      return stage === 'post_stay' || /after check-out|ended/i.test(detail) ? 'stay.backup.windowClosed' : 'stay.backup.notCheckedIn';
    }
    if (/disagree|conflict/i.test(detail)) return 'stay.backup.conflict';
    if (/no backup code/i.test(detail)) return 'stay.backup.none';
    if (isPolicyDenied(e)) {
      if (!/approve/i.test(detail)) {
        if (stage === 'pre_arrival') return 'stay.backup.notCheckedIn';
        if (stage === 'post_stay') return 'stay.backup.windowClosed';
      }
      return 'stay.backup.denied';
    }
    return 'stay.backup.forbidden';
  }
  return 'stay.backup.error';
}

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
        // Unknown outcomes are safe to retry with the same key: the reveal does not change state.
        if (!isOutcomeUnknown(e)) key.current = null;
        setState({ kind: 'failed', messageKey: backupCodeErrorKey(e, stay.stage) });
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
      {state.kind === 'failed' && (
        <p role="alert" className="ark-t-display-14">
          {t(state.messageKey)}
        </p>
      )}
    </div>
  );
}
