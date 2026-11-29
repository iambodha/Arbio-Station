import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Loading, TextLink } from '@arbio-station/ui';
import { errorCode, errorStatus, onUnauthorized, staff } from '../api';
import { LanguageSwitch, useT } from '../i18n/i18n';
import { errorMessage } from '../ui/errors';
import { SessionCtx, toSession, type Session } from './session';

type Gate =
  | { step: 'loading' }
  | { step: 'login'; notice?: 'expired' | 'signedOut' }
  | { step: 'totp' }
  | { step: 'mfa_setup' }
  | { step: 'unreachable'; error: unknown }
  | { step: 'in'; session: Session };

/**
 * Session guard: `/me` decides. 401 → sign in (email + password → TOTP), 403 MFA_SETUP_REQUIRED →
 * the account has no authenticator yet. Any 401 later (any request or the stream) comes back here.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const t = useT();
  const [gate, setGate] = useState<Gate>({ step: 'loading' });

  const signOut = useCallback(() => {
    void staff()
      .auth.signOut()
      .catch(() => undefined)
      .finally(() => setGate({ step: 'login', notice: 'signedOut' }));
  }, []);

  const check = useCallback(async () => {
    try {
      const { actor } = await staff().me();
      setGate({ step: 'in', session: toSession(actor, signOut) });
    } catch (e) {
      const status = errorStatus(e);
      if (errorCode(e) === 'MFA_SETUP_REQUIRED') setGate({ step: 'mfa_setup' });
      else if (status === 401 || status === 403) setGate({ step: 'login' });
      else setGate({ step: 'unreachable', error: e });
    }
  }, [signOut]);

  useEffect(() => {
    void check();
  }, [check]);

  useEffect(
    () =>
      onUnauthorized(() =>
        setGate((g) => (g.step === 'in' ? { step: 'login', notice: 'expired' } : g.step === 'loading' ? { step: 'login' } : g)),
      ),
    [],
  );

  useEffect(() => {
    document.title = t('app.title');
  }, [t]);

  switch (gate.step) {
    case 'loading':
      return (
        <Centre>
          <Loading />
        </Centre>
      );
    case 'login':
      return <Login notice={gate.notice} onDone={(twoFactor) => (twoFactor ? setGate({ step: 'totp' }) : void check())} />;
    case 'totp':
      return <Totp onDone={() => void check()} onBack={() => setGate({ step: 'login' })} />;
    case 'mfa_setup':
      return (
        <Centre>
          <h1 className="ark-t-display-24">{t('auth.mfaSetupTitle')}</h1>
          <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('auth.mfaSetupBody')}</p>
          <TextLink onClick={signOut}>{t('auth.signOut')}</TextLink>
        </Centre>
      );
    case 'unreachable':
      return (
        <Centre>
          <h1 className="ark-t-display-24">{t('auth.unreachableTitle')}</h1>
          <p role="alert" className="ark-t-display-16 text-[var(--ark-text-subtle)]">{errorMessage(t, gate.error)}</p>
          <TextLink onClick={() => { setGate({ step: 'loading' }); void check(); }}>{t('common.retry')}</TextLink>
        </Centre>
      );
    case 'in':
      return <SessionCtx.Provider value={gate.session}>{children}</SessionCtx.Provider>;
  }
}

export function Centre({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-[440px] flex-col justify-center gap-6 bg-[var(--ark-background)] px-5 text-[var(--ark-text-default)]">
      <div className="flex items-center justify-between">
        <p className="ark-t-display-18 font-medium tracking-[-0.01em]">
          arbio <b className="ml-1 rounded bg-[var(--ark-brand)] px-1.5 py-px font-medium text-[var(--ark-dark-100)]">ops</b>
        </p>
        <LanguageSwitch />
      </div>
      {children}
    </main>
  );
}

export const INPUT =
  'ark-focusable ark-t-display-18 w-full border-0 border-b border-[var(--ark-divider-strong)] bg-transparent py-2 outline-none focus:border-[var(--ark-text-default)]';
const LABEL = 'ark-t-mono-11uc text-[var(--ark-text-subtle)]';

function Login({ onDone, notice }: { onDone(twoFactor: boolean): void; notice?: 'expired' | 'signedOut' }) {
  const t = useT();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    staff()
      .auth.signIn(email.trim(), password)
      .then(
        (r) => onDone(r?.twoFactorRedirect === true),
        (err: unknown) =>
          setError(errorStatus(err) === 429 ? t('error.rateLimited') : errorStatus(err) === 401 ? t('auth.badCredentials') : errorMessage(t, err)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Centre>
      <h1 className="ark-t-display-40">{t('auth.signInTitle')}</h1>
      {notice && <p role="status" className="ark-t-display-14 text-[var(--ark-text-subtle)]">{notice === 'expired' ? t('auth.sessionExpired') : t('auth.signedOut')}</p>}
      <form onSubmit={submit} className="flex flex-col gap-6">
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t('auth.email')}</span>
          <input className={INPUT} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t('auth.password')}</span>
          <input className={INPUT} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? t('auth.signingIn') : t('auth.continue')}
        </Button>
      </form>
    </Centre>
  );
}

function Totp({ onDone, onBack }: { onDone(): void; onBack(): void }) {
  const t = useT();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    staff()
      .auth.verifyTotp(code)
      .then(onDone, (err: unknown) => {
        setCode('');
        setError(errorStatus(err) === 429 ? t('error.rateLimited') : errorStatus(err) === 401 || errorStatus(err) === 400 ? t('auth.badCode') : errorMessage(t, err));
      })
      .finally(() => setBusy(false));
  };
  return (
    <Centre>
      <h1 className="ark-t-display-40">{t('auth.totpTitle')}</h1>
      <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t('auth.totpBody')}</p>
      <form onSubmit={submit} className="flex flex-col gap-6">
        <CodeInput value={code} onChange={setCode} />
        {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || code.length !== 6}>
          {busy ? t('auth.checking') : t('auth.verify')}
        </Button>
        <TextLink muted onClick={onBack}>
          {t('common.back')}
        </TextLink>
      </form>
    </Centre>
  );
}

export function CodeInput({ value, onChange }: { value: string; onChange(v: string): void }) {
  const t = useT();
  return (
    <input
      className={`${INPUT} tracking-[0.4em]`}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      required
      // biome-ignore lint/a11y/noAutofocus: the code field is the only thing on this screen.
      autoFocus
      aria-label={t('auth.codeLabel')}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
    />
  );
}
