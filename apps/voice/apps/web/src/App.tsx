import { useCallback, useEffect, useState } from 'react';
import { CircleAlert, LoaderCircle, X } from 'lucide-react';
import type { Role } from '@arbio-station/voice-protocol';
import { createSession } from '@arbio-station/voice-client/lib/api';
import { buildSessionPath, readCreatedLinks, rememberCreatedLinks, rememberToken, resolveBrowserAccess, type AccessReady, type AccessResolution } from '@arbio-station/voice-client/lib/auth';
import { errorMessageForRole } from '@arbio-station/voice-client/lib/errorPresentation';
import { useSessionController } from '@arbio-station/voice-client/lib/useSessionController';
import type { ConnectionState } from '@arbio-station/voice-client/lib/sessionReducer';
import { GuestView } from './components/GuestView';
import { HumanView } from './components/HumanView';
import { OperatorView } from './components/OperatorView';
import { SessionCreationForm, type SessionCreationInput } from './components/SessionCreationForm';

function roleTitle(role: Role): string {
  if (role === 'guest') return 'Guest';
  if (role === 'human') return 'Human support';
  return 'Restricted inspector';
}

/** Participant-facing loading copy: no transport/protocol internals. */
export function sessionLoadingCopy(connection: ConnectionState): { title: string; body: string } {
  if (connection === 'reconnecting' || connection === 'disconnected') {
    return {
      title: 'Reconnecting to the session',
      body: 'The connection was interrupted. Arbio Station is trying to bring you back into the session; you can retry if this takes too long.'
    };
  }
  return {
    title: 'Joining the session',
    body: 'Setting up your place in the session. This usually takes a few seconds.'
  };
}

function CreateSessionScreen({ onCreated }: { onCreated: (access: AccessReady, links: Record<Role, string>) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = useCallback(async (input: SessionCreationInput): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createSession(input);
      rememberToken(window.sessionStorage, created.session.id, 'operator', created.tokens.operator);
      window.history.replaceState(null, '', buildSessionPath(created.session.id, 'operator'));
      onCreated({ kind: 'ready', sessionId: created.session.id, role: 'operator', token: created.tokens.operator }, created.links);
    } catch {
      setError('The session could not be created. Start the local Arbio Station API, then try again.');
    } finally {
      setBusy(false);
    }
  }, [busy, onCreated]);

  return (
    <main className="setup-screen">
      <section className="panel setup-panel" aria-labelledby="setup-title">
        <h1 id="setup-title">Create an Arbio Station test room</h1>
        <p className="muted-text">
          Choose the guest and human-support languages before starting. The operator session supplies separate capability-protected guest and human links.
        </p>
        <SessionCreationForm
          busy={busy}
          error={error}
          submitLabel={busy ? 'Creating session…' : 'Create session'}
          onSubmit={create}
        />
      </section>
    </main>
  );
}

function InvalidAccessScreen({ reason }: { reason: string }) {
  return (
    <main className="setup-screen">
      <section className="panel setup-panel" aria-labelledby="invalid-link-title">
        <div className="error-heading"><CircleAlert aria-hidden="true" size={22} /><h1 id="invalid-link-title">Session link unavailable</h1></div>
        <p>{reason}</p>
        <a className="button primary link-button" href="/">Create a new local operator session</a>
      </section>
    </main>
  );
}

function SessionApp({ access, createdLinks, onSessionCreated }: { access: AccessReady; createdLinks: Record<Role, string> | null; onSessionCreated: (access: AccessReady, links: Record<Role, string>) => void }) {
  const controller = useSessionController(access);
  const { state } = controller;
  const snapshot = state.snapshot;
  const loadingCopy = sessionLoadingCopy(state.connection);

  useEffect(() => {
    document.title = `Arbio Station — ${roleTitle(controller.role)}`;
    return () => {
      document.title = 'Arbio Station voice session';
    };
  }, [controller.role]);

  return (
    <div className={`app-shell role-${controller.role}`}>
      <a className="skip-link" href="#main-content">Skip to session content</a>
      <header className="app-header">
        <div>
          <strong className="brand">Arbio Station</strong>
          <span className="header-divider" aria-hidden="true" />
          <span>{roleTitle(controller.role)}</span>
        </div>
        <div className="header-session" aria-label="Session status">
          {snapshot ? <span>{snapshot.status === 'active' ? 'Active session' : 'Session ended'}</span> : <span>Loading session</span>}
          {snapshot?.demo ? <span className="demo-badge header-demo">demo/unconfigured providers</span> : null}
        </div>
      </header>

      {state.lastError ? (
        <div className="global-error" role="alert">
          <CircleAlert aria-hidden="true" size={18} />
          <span>{errorMessageForRole(state.lastError, controller.role)}</span>
          <button type="button" className="icon-button inverse" onClick={controller.actions.dismissError} aria-label="Dismiss error">
            <X aria-hidden="true" size={16} />
          </button>
        </div>
      ) : null}

      <main id="main-content" className="main-content">
        {!snapshot ? (
          <section className="panel loading-panel" aria-live="polite">
            <LoaderCircle aria-hidden="true" size={22} className="spinner" />
            <h1>{loadingCopy.title}</h1>
            <p className="muted-text">{loadingCopy.body}</p>
            {state.connection === 'disconnected' || state.connection === 'reconnecting' ? (
              <button type="button" className="button secondary" onClick={controller.actions.reconnectNow}>Retry connection</button>
            ) : null}
          </section>
        ) : controller.role === 'guest' ? (
          <GuestView controller={controller} />
        ) : controller.role === 'human' ? (
          <HumanView controller={controller} />
        ) : (
          <OperatorView controller={controller} createdLinks={createdLinks} onSessionCreated={onSessionCreated} />
        )}
      </main>
    </div>
  );
}

export default function App() {
  const [access, setAccess] = useState<AccessResolution>(() => resolveBrowserAccess(window));
  const [createdLinks, setCreatedLinks] = useState<Record<Role, string> | null>(null);

  const handleCreated = useCallback((readyAccess: AccessReady, links: Record<Role, string>): void => {
    rememberCreatedLinks(window.sessionStorage, readyAccess.sessionId, links);
    setCreatedLinks(links);
    setAccess(readyAccess);
  }, []);

  useEffect(() => {
    if (access.kind !== 'ready' || access.role !== 'operator' || createdLinks) return;
    const storedLinks = readCreatedLinks(window.sessionStorage, access.sessionId);
    if (storedLinks) setCreatedLinks(storedLinks);
  }, [access, createdLinks]);

  if (access.kind === 'create') return <CreateSessionScreen onCreated={handleCreated} />;
  if (access.kind === 'invalid') return <InvalidAccessScreen reason={access.reason} />;
  return <SessionApp key={`${access.sessionId}:${access.role}`} access={access} createdLinks={createdLinks} onSessionCreated={handleCreated} />;
}
