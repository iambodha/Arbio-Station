import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { Button } from '../ui/Button';
import { Divider } from '../ui/Divider';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';
import { DEMO_PRESETS, berlinLocalToIso, errorCode, errorStatus, errorText, isLead, signOutStaff, staff } from './api';
import { MOCK_MODE, getClient, resetClient, isProblem } from './client';
import type { LiveState } from './types';

export type Session = { context?: import('./types').Actor['session']; name: string; initials: string; lead: boolean; demoMode: boolean };
const SessionCtx = createContext<Session | null>(null);
export const useSession = () => useContext(SessionCtx)!;
export const useOptionalSession = () => useContext(SessionCtx);

type Gate =
  | { step: 'loading' }
  | { step: 'unavailable'; message: string }
  | { step: 'forbidden'; message: string }
  | { step: 'login' }
  | { step: 'totp' }
  | { step: 'mfa_setup' }
  | { step: 'in'; session: Session };

export function formatGuestLinkUrl(origin: string, reservationId: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/s/${encodeURIComponent(reservationId)}#t=${encodeURIComponent(token)}`;
}

/** /staff/*: session guard (me() → 401 → Login, 403 → Access denied with Sign out), then the staff frame. */
export default function StaffApp() {
  const [gate, setGate] = useState<Gate>({ step: 'loading' });
  const signOut = useCallback(() => {
    void signOutStaff().finally(() => {
      resetClient();
      setGate({ step: 'login' });
    });
  }, []);
  const check = useCallback(async () => {
    if (MOCK_MODE) {
      const a = await getClient().me();
      setGate({ step: 'in', session: { name: a.name, initials: a.initials, lead: true, demoMode: false } });
      return;
    }
    try {
      const a = await getClient().me();
      const actor = a.session?.actor;
      setGate({ step: 'in', session: { context: a.session, name: a.name, initials: a.initials, lead: actor?.kind === 'staff' && isLead(actor.roles), demoMode: a.session?.runtime.demo === true } });
    } catch (e) {
      if ((isProblem(e) && e.type === 'mfa_setup_required') || errorCode(e) === 'MFA_SETUP_REQUIRED') {
        setGate({ step: 'mfa_setup' });
        return;
      }
      if ((isProblem(e) && e.status === 403) || errorStatus(e) === 403) {
        const msg = isProblem(e) ? (e.detail || e.title) : errorText(e);
        setGate({ step: 'forbidden', message: msg || 'Your account does not have staff access.' });
        return;
      }
      if (isProblem(e) && e.status !== 401) {
        setGate({ step: 'unavailable', message: e.title });
        return;
      }
      setGate({ step: 'login' });
    }
  }, []);
  useEffect(() => {
    void check();
    const invalid = () => setGate({ step: 'login' });
    window.addEventListener('staff-session-invalidated', invalid);
    return () => {
      window.removeEventListener('staff-session-invalidated', invalid);
      resetClient();
    };
  }, [check]);
  useEffect(() => { document.title = 'Staff · Arbio'; }, []);

  if (gate.step === 'unavailable') return <Centre><ErrorState message={gate.message} onRetry={() => void check()} /></Centre>;
  if (gate.step === 'loading') return <Centre><Loading /></Centre>;
  if (gate.step === 'login') return <Login onDone={r => (r ? setGate({ step: 'totp' }) : void check())} />;
  if (gate.step === 'totp') return <Totp onDone={() => void check()} onBack={() => setGate({ step: 'login' })} />;
  if (gate.step === 'mfa_setup') {
    return (
      <Centre>
        <h1 className="ark-t-display-32">Two-factor setup needed</h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">Your account has no authenticator yet. Ask a lead to set it up, then sign in again.</p>
        <TextLink onClick={signOut}>Sign out</TextLink>
      </Centre>
    );
  }
  if (gate.step === 'forbidden') {
    return (
      <Centre>
        <h1 className="ark-t-display-32">Access denied</h1>
        <p role="alert" className="ark-t-display-16 text-[var(--ark-text-subtle)]">
          {gate.message}
        </p>
        <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">
          You are signed in with an account that lacks staff permissions. Sign out to switch to a provisioned staff account.
        </p>
        <div><Button variant="outline" onClick={signOut}>Sign out</Button></div>
      </Centre>
    );
  }
  return <SessionCtx.Provider value={gate.session}><Frame onSignOut={signOut} /></SessionCtx.Provider>;
}

function Centre({ children }: { children: ReactNode }) {
  return <main className="mx-auto flex min-h-dvh max-w-[420px] flex-col justify-center gap-6 px-5">{children}</main>;
}
const INPUT = 'ark-focusable ark-t-display-18 w-full border-0 border-b border-[var(--ark-divider-strong)] bg-transparent py-2 outline-none focus:border-[var(--ark-text-default)]';

function Login({ onDone }: { onDone(twoFactor: boolean): void }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    staff.auth.signIn(email.trim(), password).then(r => onDone(r?.twoFactorRedirect === true), (err: unknown) => setError(errorStatus(err) === 429 ? 'Too many attempts. Wait a minute and try again.' : errorText(err))).finally(() => setBusy(false));
  };
  return (
    <Centre>
      <p className="ark-t-display-24">Arbio <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">Staff</span></p>
      <h1 className="ark-t-display-40">Sign in</h1>
      <form onSubmit={submit} className="flex flex-col gap-6">
        <label className="flex flex-col gap-1"><span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">Email</span><input className={INPUT} type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
        <label className="flex flex-col gap-1"><span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">Password</span><input className={INPUT} type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
        {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
        <Button type="submit" size="lg" disabled={busy}>{busy ? 'Signing in' : 'Continue'}</Button>
      </form>
    </Centre>
  );
}

function Totp({ onDone, onBack }: { onDone(): void; onBack(): void }) {
  const [code, setCode] = useState(''); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    staff.auth.verifyTotp(code).then(onDone, (err: unknown) => setError(errorText(err))).finally(() => setBusy(false));
  };
  return (
    <Centre>
      <h1 className="ark-t-display-40">Authenticator code</h1>
      <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">Enter the 6-digit code from your authenticator app.</p>
      <form onSubmit={submit} className="flex flex-col gap-6">
        <input className={`${INPUT} tracking-[0.4em]`} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus
          aria-label="6-digit code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} />
        {error && <p role="alert" className="ark-t-display-14 text-red">{error}</p>}
        <Button type="submit" size="lg" disabled={busy || code.length !== 6}>{busy ? 'Checking' : 'Verify'}</Button>
        <TextLink muted onClick={onBack}>Back</TextLink>
      </form>
    </Centre>
  );
}

const NAV_CLS = ({ isActive }: { isActive: boolean }) => `ark-focusable rounded-sm px-2 py-1 hover:text-[var(--ark-text-default)] ${isActive ? 'font-medium text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`;

const LIVE_TEXT: Record<LiveState, string> = { live: 'Live', reconnecting: 'Reconnecting…', stale: 'Stale' };
const LIVE_DOT: Record<LiveState, string> = { live: 'bg-[#3fa66b]', reconnecting: 'bg-[var(--ark-amber)]', stale: 'bg-[var(--ark-red)]' };
function LiveIndicator() {
  const [live, setLive] = useState<LiveState | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  useEffect(() => getClient().subscribe(() => {}, s => { setLive(s); if (s === 'live') setUnavailable(null); }, p => setUnavailable(p.title)), []);
  if (!live) return null;
  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ark-text-subtle)]">
      <i aria-hidden className={`inline-block h-[7px] w-[7px] rounded-full ${LIVE_DOT[live]} ${live === 'live' ? 'motion-safe:animate-pulse' : ''}`} />{unavailable ?? LIVE_TEXT[live]}
    </span>
  );
}

function Frame({ onSignOut }: { onSignOut(): void }) {
  const { name, initials, lead, demoMode } = useSession();
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (!toolsOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolsOpen(false);
    };
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [toolsOpen]);

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--ark-background)] text-[var(--ark-text-default)]">
      <header className="ark-t-display-14 flex h-12 shrink-0 items-center gap-4 border-b border-[var(--ark-divider-medium)] px-4">
        <Link to="/staff" className="ark-focusable rounded-sm font-medium tracking-[-0.01em]">arbio <b className="ml-1.5 rounded bg-[var(--ark-brand)] px-1.5 py-px font-medium text-[var(--ark-dark-100)]">station</b></Link>
        <nav aria-label="Staff"><NavLink end to="/staff" className={NAV_CLS}>Operations</NavLink></nav>
        {MOCK_MODE && <span className="ark-t-mono-11uc rounded border border-transparent bg-[var(--ark-amber)] px-1.5 py-0.5 text-[var(--ark-dark-100)]">Mock data</span>}
        <span className="flex-1" />
        <LiveIndicator />
        {!MOCK_MODE && (
          <details ref={toolsRef} open={toolsOpen} className="relative">
            <summary onClick={e => { e.preventDefault(); setToolsOpen(o => !o); }} className="ark-focusable cursor-pointer list-none rounded-sm px-2 text-[var(--ark-text-subtle)]" aria-label="More tools">⋯</summary>
            {toolsOpen && (
              <div className="absolute right-0 top-8 z-10 w-[min(560px,90vw)] rounded-lg border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] p-4 shadow-lg">
                {demoMode && lead && <DemoBar />}
                <GuestLinkTool />
              </div>
            )}
          </details>
        )}
        <span title={name} aria-label={name} className="grid h-[26px] w-[26px] place-items-center rounded-full bg-[var(--ark-background-tint)] text-[11px]">{initials}</span>
        <TextLink muted onClick={onSignOut}>Sign out</TextLink>
      </header>
      <main id="main" className="flex h-[calc(100dvh-48px)] min-h-0 flex-col"><Outlet /></main>
    </div>
  );
}

/** Lead only, DEMO_MODE only (D6): reset and advance the demo clock. */
function DemoBar() {
  const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [free, setFree] = useState('2026-11-28T14:00');
  const run = (label: string, p: Promise<unknown>) => {
    setBusy(true); setMsg(null);
    p.then(() => setMsg(`${label}: done`), (e: unknown) => setMsg(`${label}: ${errorText(e)}`)).finally(() => setBusy(false));
  };
  return (
    <section aria-label="Demo controls" className="mb-8 flex flex-col gap-3">
      <div className="ark-t-display-14 flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">Demo</span>
        <TextLink disabled={busy} onClick={() => run('Reset', staff.demo.reset())}>Reset</TextLink>
        <span className="text-[var(--ark-text-subtle)]">Advance to</span>
        {DEMO_PRESETS.map(p => <TextLink key={p.until} disabled={busy} onClick={() => run(`Advance to ${p.label}`, staff.demo.advance(p.until))}>{p.label}</TextLink>)}
        <input type="datetime-local" aria-label="Advance to (Berlin time)" value={free} onChange={e => setFree(e.target.value)} className="ark-focusable border-0 border-b border-[var(--ark-divider-strong)] bg-transparent" />
        <TextLink disabled={busy || !free} onClick={() => run(`Advance to ${free}`, staff.demo.advance(berlinLocalToIso(free)))}>Go</TextLink>
      </div>
      {msg && <p role="status" className="ark-t-display-14 text-[var(--ark-text-subtle)]">{msg}</p>}
      <Divider />
    </section>
  );
}

/** Staff → guest hand-off (D5): issue a guest link for a reservation. */
export function GuestLinkTool({ reservationId: fixed }: { reservationId?: string }) {
  const [open, setOpen] = useState(false); const [rid, setRid] = useState(fixed ?? '');
  const [link, setLink] = useState<string | null>(null); const [error, setError] = useState<string | null>(null);
  const issue = (e?: FormEvent) => {
    e?.preventDefault(); setError(null); setLink(null);
    const r = rid.trim();
    staff.guestLink(r).then(({ token }) => setLink(formatGuestLinkUrl(location.origin, r, token)), (err: unknown) => setError(errorText(err)));
  };
  if (!open) return <p className="ark-t-display-14 mb-6"><TextLink muted onClick={() => (fixed ? (setOpen(true), issue()) : setOpen(true))}>Guest link{fixed ? ` for ${fixed}` : ''}</TextLink></p>;
  return (
    <section aria-label="Guest link" className="ark-t-display-14 mb-8 flex flex-col gap-2">
      {!fixed && (
        <form onSubmit={issue} className="flex flex-wrap items-center gap-3">
          <input aria-label="Reservation ID" placeholder="rsv-…" value={rid} onChange={e => setRid(e.target.value)} className="ark-focusable border-0 border-b border-[var(--ark-divider-strong)] bg-transparent py-1" />
          <TextLink onClick={() => issue()}>Create link</TextLink>
          <TextLink muted onClick={() => { setOpen(false); setLink(null); }}>Close</TextLink>
        </form>
      )}
      {link && (
        <p className="flex flex-wrap items-center gap-3 break-all">
          <StatusDot tone="lime" />
          <a className="underline underline-offset-4" href={link} target="_blank" rel="noreferrer">{link}</a>
          <TextLink muted onClick={() => void navigator.clipboard?.writeText(link)}>Copy</TextLink>
        </p>
      )}
      {error && <p role="alert" className="text-red">{error}</p>}
    </section>
  );
}
