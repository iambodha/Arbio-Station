import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { subscribeStream, type StaffActorView } from '@arbio-station/api-client';
import { API_URL } from '../clients/api/config';
import { Button } from '../ui/Button';
import { Divider } from '../ui/Divider';
import { Loading } from '../ui/Loading';
import { StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';
import { DEMO_PRESETS, berlinLocalToIso, errorCode, errorStatus, errorText, isLead, staff, teamLabel } from './api';

type Session = { actor: StaffActorView; demoMode: boolean };
const SessionCtx = createContext<Session | null>(null);
export const useSession = () => useContext(SessionCtx)!;

/** Calls `refetch` (debounced 300 ms) whenever the API commits a domain event. */
export function useLive(refetch: () => void) {
  const ref = useRef(refetch);
  ref.current = refetch;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeStream({
      baseUrl: API_URL,
      onMessage: m => { if (m.event === 'event') { clearTimeout(timer); timer = setTimeout(() => ref.current(), 300); } },
      onError: () => undefined,
    });
    return () => { clearTimeout(timer); off(); };
  }, []);
}

/** Load → refetch helper for staff screens. */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const run = useCallback(() => {
    load().then(d => { if (live.current) { setData(d); setError(null); } }, (e: unknown) => { if (live.current) setError(errorText(e)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { live.current = true; run(); return () => { live.current = false; }; }, [run]);
  useLive(run);
  return { data, error, reload: run };
}

type Gate = { step: 'loading' } | { step: 'login' } | { step: 'totp' } | { step: 'mfa_setup' } | { step: 'in'; session: Session };

/** /staff/*: session guard (me() → 401/403 → Login), then the staff frame. */
export default function StaffApp() {
  const [gate, setGate] = useState<Gate>({ step: 'loading' });
  const check = useCallback(async () => {
    try {
      const [{ actor }, health] = await Promise.all([staff.me(), staff.health().catch(() => ({ status: 'ok' as const, demoMode: false }))]);
      setGate({ step: 'in', session: { actor, demoMode: health.demoMode === true } });
    } catch (e) {
      setGate(errorCode(e) === 'MFA_SETUP_REQUIRED' ? { step: 'mfa_setup' } : { step: 'login' });
    }
  }, []);
  useEffect(() => { void check(); }, [check]);
  useEffect(() => { document.title = 'Staff · Arbio'; }, []);

  if (gate.step === 'loading') return <Centre><Loading /></Centre>;
  if (gate.step === 'login') return <Login onDone={r => (r ? setGate({ step: 'totp' }) : void check())} />;
  if (gate.step === 'totp') return <Totp onDone={() => void check()} onBack={() => setGate({ step: 'login' })} />;
  if (gate.step === 'mfa_setup') return <Centre><h1 className="ark-t-display-32">Two-factor setup needed</h1><p className="ark-t-display-16 text-[var(--ark-text-subtle)]">Your account has no authenticator yet. Ask a lead to set it up, then sign in again.</p><TextLink onClick={() => void staff.auth.signOut().finally(() => setGate({ step: 'login' }))}>Sign out</TextLink></Centre>;
  return <SessionCtx.Provider value={gate.session}><Frame onSignOut={() => void staff.auth.signOut().finally(() => setGate({ step: 'login' }))} /></SessionCtx.Provider>;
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

const NAV_CLS = ({ isActive }: { isActive: boolean }) => `ark-focusable rounded-sm hover:text-[var(--ark-text-default)] ${isActive ? 'font-medium text-[var(--ark-text-default)]' : ''}`;

function Frame({ onSignOut }: { onSignOut(): void }) {
  const { actor, demoMode } = useSession();
  return (
    <div className="min-h-dvh">
      <aside className="flex items-center gap-6 px-5 py-4 sm:fixed sm:inset-y-0 sm:left-0 sm:w-[200px] sm:flex-col sm:items-start sm:py-7 sm:pl-9">
        <Link to="/staff" className="ark-focusable ark-t-display-24 rounded-sm">Arbio <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">Staff</span></Link>
        <nav aria-label="Staff" className="ark-t-display-16 flex gap-4 text-[var(--ark-text-subtle)] sm:mt-6 sm:flex-col sm:gap-3">
          <NavLink end to="/staff" className={NAV_CLS}>Inbox</NavLink>
          <NavLink to="/staff/buildings" className={NAV_CLS}>Buildings</NavLink>
        </nav>
        <div className="ark-t-display-14 ml-auto flex flex-col items-end gap-2 text-[var(--ark-text-subtle)] sm:mt-auto sm:ml-0 sm:items-start">
          <span>{actor.staffId}</span>
          <span className="ark-t-mono-11uc">{teamLabel(actor.team)}{isLead(actor.roles) ? ' · lead' : ''}</span>
          <TextLink muted onClick={onSignOut}>Sign out</TextLink>
        </div>
      </aside>
      <main id="main" className="mx-auto flex max-w-[760px] flex-col px-5 pt-2 pb-28 sm:ml-[200px] sm:px-8 sm:py-12 lg:mx-auto">
        {demoMode && isLead(actor.roles) && <DemoBar />}
        <GuestLinkTool />
        <Outlet />
      </main>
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
    staff.guestLink(r).then(({ token }) => setLink(`${location.origin}/s/${encodeURIComponent(r)}?t=${encodeURIComponent(token)}`), (err: unknown) => setError(errorText(err)));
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
