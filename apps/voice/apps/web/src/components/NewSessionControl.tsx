import { useState } from 'react';
import type { Role } from '@arbio-station/voice-protocol';
import { createSession } from '@arbio-station/voice-client/lib/api';
import { buildSessionPath, rememberToken, type AccessReady } from '@arbio-station/voice-client/lib/auth';
import { SessionCreationForm, type SessionCreationInput } from './SessionCreationForm';

export function NewSessionControl({ onCreated, endCurrentSession }: { onCreated: (access: AccessReady, links: Record<Role, string>) => void; endCurrentSession: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (input: SessionCreationInput): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await endCurrentSession();
      const created = await createSession(input);
      rememberToken(window.sessionStorage, created.session.id, 'operator', created.tokens.operator);
      window.history.replaceState(null, '', buildSessionPath(created.session.id, 'operator'));
      onCreated({ kind: 'ready', sessionId: created.session.id, role: 'operator', token: created.tokens.operator }, created.links);
    } catch {
      setError('The replacement session could not be created. The current session may already be ended; try again or return to the start screen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="new-session-title">
      <h2 id="new-session-title">Start a different test session</h2>
      <p className="muted-text">
        Ends the current session and cleans up its media before creating a separate operator session. Choose the actual guest/support language pair; local WebRTC remains the baseline when Vonage is unavailable.
      </p>
      <SessionCreationForm
        busy={busy}
        error={error}
        submitLabel={busy ? 'Ending and creating…' : 'End current and create replacement'}
        submitVariant="secondary"
        onSubmit={create}
      />
    </section>
  );
}
