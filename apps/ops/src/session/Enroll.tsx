import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { EnrollmentInfo } from '@arbio-station/api-client';
import { Button, Loading } from '@arbio-station/ui';
import { errorStatus, staff } from '../api';
import { dateTime } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { errorMessage } from '../ui/errors';
import { Qr } from '../ui/Qr';
import { Centre, CodeInput, INPUT } from './SessionGate';

export const MIN_PASSWORD = 12;

/** The secret from an otpauth:// URI, for typing it in by hand. */
export function totpSecret(uri: string): string | null {
  try {
    return new URL(uri).searchParams.get('secret');
  } catch {
    return null;
  }
}

type Step =
  | { kind: 'loading' }
  | { kind: 'invalid' }
  | { kind: 'error'; error: unknown }
  | { kind: 'password'; info: EnrollmentInfo }
  | { kind: 'totp'; info: EnrollmentInfo; totpUri: string }
  | { kind: 'done' };

/** /ops/enroll/:token: the one-time link from `pnpm staff:create`. Password → authenticator → signed in. */
export default function Enroll() {
  const t = useT();
  const loc = useLocale();
  const navigate = useNavigate();
  const { token = '' } = useParams();
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setStep({ kind: 'loading' });
    staff()
      .enrollment.info(token)
      .then(
        (info) => live && setStep({ kind: 'password', info }),
        (e: unknown) => live && setStep(errorStatus(e) === 404 || errorStatus(e) === 410 ? { kind: 'invalid' } : { kind: 'error', error: e }),
      );
    return () => {
      live = false;
    };
  }, [token, attempt]);

  useEffect(() => {
    document.title = t('enroll.title');
  }, [t]);

  if (step.kind === 'loading') return <Centre><Loading /></Centre>;
  if (step.kind === 'invalid')
    return (
      <Centre>
        <h1 className="ark-t-display-32">{t('enroll.invalidTitle')}</h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('enroll.invalidBody')}</p>
      </Centre>
    );
  if (step.kind === 'error')
    return (
      <Centre>
        <h1 className="ark-t-display-32">{t('auth.unreachableTitle')}</h1>
        <p role="alert" className="ark-t-display-16 text-[var(--ark-text-subtle)]">{errorMessage(t, step.error)}</p>
        <Button onClick={() => setAttempt((n) => n + 1)}>{t('common.retry')}</Button>
      </Centre>
    );
  if (step.kind === 'done')
    return (
      <Centre>
        <h1 className="ark-t-display-32">{t('enroll.doneTitle')}</h1>
        <Button onClick={() => navigate('/', { replace: true })}>{t('enroll.open')}</Button>
      </Centre>
    );
  if (step.kind === 'password')
    return (
      <PasswordStep
        info={step.info}
        expires={dateTime(step.info.expiresAt, loc)}
        onDone={(totpUri) => setStep({ kind: 'totp', info: step.info, totpUri })}
        token={token}
      />
    );
  return <TotpStep token={token} totpUri={step.totpUri} onBack={() => setStep({ kind: 'password', info: step.info })} onDone={() => setStep({ kind: 'done' })} />;
}

function PasswordStep({ info, expires, token, onDone }: { info: EnrollmentInfo; expires: string; token: string; onDone(totpUri: string): void }) {
  const t = useT();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tooShort = pw.length > 0 && pw.length < MIN_PASSWORD;
  const mismatch = pw2.length > 0 && pw !== pw2;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pw.length < MIN_PASSWORD || pw !== pw2) return;
    setBusy(true);
    setError(null);
    staff()
      .enrollment.setPassword(token, pw)
      .then((r) => onDone(r.totpUri), (err: unknown) => setError(errorMessage(t, err)))
      .finally(() => setBusy(false));
  };
  return (
    <Centre>
      <h1 className="ark-t-display-40">{t('enroll.welcome', { name: info.name })}</h1>
      <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('enroll.intro', { email: info.email, expires })}</p>
      <ol className="ark-t-mono-11uc m-0 flex list-none gap-4 p-0 text-[var(--ark-text-subtle)]" aria-label={t('enroll.steps')}>
        <li aria-current="step" className="text-[var(--ark-text-default)]">1 · {t('enroll.stepPassword')}</li>
        <li>2 · {t('enroll.stepAuthenticator')}</li>
      </ol>
      <form onSubmit={submit} className="flex flex-col gap-6">
        <input type="email" autoComplete="username" value={info.email} readOnly hidden />
        <label className="flex flex-col gap-1">
          <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('enroll.newPassword')}</span>
          <input className={INPUT} type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={pw} onChange={(e) => setPw(e.target.value)} aria-describedby="pw-hint" />
          <span id="pw-hint" className={`text-xs ${tooShort ? 'text-red' : 'text-[var(--ark-text-subtle)]'}`}>{t('enroll.passwordHint', { n: MIN_PASSWORD })}</span>
        </label>
        <label className="flex flex-col gap-1">
          <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('enroll.repeatPassword')}</span>
          <input className={INPUT} type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} />
          {mismatch && <span className="text-xs text-red">{t('enroll.mismatch')}</span>}
        </label>
        {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || pw.length < MIN_PASSWORD || pw !== pw2}>
          {busy ? t('common.saving') : t('auth.continue')}
        </Button>
      </form>
    </Centre>
  );
}

function TotpStep({ token, totpUri, onDone, onBack }: { token: string; totpUri: string; onDone(): void; onBack(): void }) {
  const t = useT();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const secret = totpSecret(totpUri);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    staff()
      .enrollment.verify(token, code)
      .then(onDone, (err: unknown) => {
        setCode('');
        setError(errorStatus(err) === 400 || errorStatus(err) === 401 ? t('auth.badCode') : errorMessage(t, err));
      })
      .finally(() => setBusy(false));
  };
  return (
    <Centre>
      <h1 className="ark-t-display-32">{t('enroll.scanTitle')}</h1>
      <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('enroll.scanBody')}</p>
      <Qr value={totpUri} label={t('enroll.qrLabel')} />
      {secret && (
        <p className="ark-t-display-14">
          <span className="text-[var(--ark-text-subtle)]">{t('enroll.manualKey')} </span>
          <code className="select-all break-all font-mono">{secret}</code>
        </p>
      )}
      <form onSubmit={submit} className="flex flex-col gap-6">
        <CodeInput value={code} onChange={setCode} />
        {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || code.length !== 6}>
          {busy ? t('auth.checking') : t('auth.verify')}
        </Button>
        <button type="button" onClick={onBack} className="ark-focusable ark-t-display-14 self-start text-[var(--ark-text-subtle)] underline underline-offset-4">
          {t('common.back')}
        </button>
      </form>
    </Centre>
  );
}
