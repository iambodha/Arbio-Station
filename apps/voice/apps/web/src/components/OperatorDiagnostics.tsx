import { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import type { ProviderHealth, SessionSnapshot } from '@arbio-station/voice-protocol';
import { fetchHealth } from '@arbio-station/voice-client/lib/api';
import type { ClientError, ConnectionState, PeerState } from '@arbio-station/voice-client/lib/sessionReducer';

function healthClass(state: ProviderHealth['state']): string {
  if (state === 'failed') return 'error';
  if (state === 'degraded') return 'warning';
  return 'neutral';
}

export function OperatorDiagnostics({
  snapshot,
  connection,
  reconnectAttempt,
  peerState,
  lastError = null
}: {
  snapshot: SessionSnapshot;
  connection: ConnectionState;
  reconnectAttempt: number;
  peerState: PeerState;
  lastError?: ClientError | null;
}) {
  const [health, setHealth] = useState<ProviderHealth[]>(snapshot.providers);
  const [refreshing, setRefreshing] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);

  useEffect(() => {
    setHealth(snapshot.providers);
  }, [snapshot.providers]);

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    setHealthError(null);
    try {
      const result = await fetchHealth();
      setHealth(result.providers);
    } catch {
      setHealthError('Provider health could not be refreshed. Snapshot health remains visible.');
    } finally {
      setRefreshing(false);
    }
  }, []);

  return (
    <section className="panel diagnostics-panel" aria-labelledby="diagnostics-title">
      <div className="panel-heading">
        <div>
          <h2 id="diagnostics-title">Connection and provider health</h2>
          <p className="muted-text">Configuration is not live validation. Absence of an error is not proof that a provider processed audio.</p>
        </div>
        <button type="button" className="icon-button" onClick={() => void refresh()} aria-label="Refresh provider health" disabled={refreshing}>
          <RefreshCw aria-hidden="true" size={17} />
        </button>
      </div>

      <dl className="diagnostic-grid">
        <div><dt>WebSocket</dt><dd>{connection}{reconnectAttempt > 0 ? ` · retry ${reconnectAttempt}` : ''}</dd></div>
        <div><dt>Original peer</dt><dd>{peerState}</dd></div>
        <div><dt>Transport</dt><dd>{snapshot.transport === 'local' ? 'local WebRTC originals' : 'Vonage original room'}</dd></div>
        <div><dt>Conversation version</dt><dd>{snapshot.version}</dd></div>
        <div><dt>Mode epoch</dt><dd>{snapshot.modeEpoch}</dd></div>
        <div><dt>Demo mode</dt><dd>{snapshot.demo ? 'labelled demo/unconfigured provider flow' : 'not marked demo'}</dd></div>
      </dl>

      {lastError ? (
        <div className="operator-error-detail" role="note">
          <strong>Latest client diagnostic</strong>
          <span><code>{lastError.code}</code> — {lastError.message}</span>
        </div>
      ) : null}

      <h3 className="subsection-title"><Activity aria-hidden="true" size={16} /> Providers</h3>
      {healthError ? <p className="status-text warning">{healthError}</p> : null}
      {health.length === 0 ? <div className="empty-state small">No provider health entries were supplied.</div> : (
        <ol className="health-list">
          {health.map((provider) => (
            <li key={provider.id}>
              <span className={`health-state ${healthClass(provider.state)}`}>{provider.state}</span>
              <strong>{provider.label}</strong>
              <span>{provider.configured ? 'configured' : 'unconfigured'}</span>
              {provider.detail ? <span className="muted-text">{provider.detail}</span> : null}
            </li>
          ))}
        </ol>
      )}

      <h3 className="subsection-title">Participants</h3>
      {snapshot.participants.length === 0 ? <div className="empty-state small">No participants are currently present.</div> : (
        <ol className="participant-list">
          {snapshot.participants.map((participant) => (
            <li key={participant.id}>
              <strong>{participant.role}</strong>
              <span>{participant.language.toUpperCase()}</span>
              <span>{participant.muted ? 'muted' : 'not muted'}</span>
              <span>joined {new Date(participant.joinedAt).toLocaleTimeString()}</span>
            </li>
          ))}
        </ol>
      )}

      <h3 className="subsection-title">Known coverage gaps</h3>
      {snapshot.gaps.length === 0 ? <p className="muted-text">No coverage gaps reported in the current snapshot.</p> : (
        <ol className="gap-list">
          {snapshot.gaps.map((gap) => (
            <li key={gap.id}>
              <strong>{gap.reason}</strong>
              <span>{new Date(gap.startedAt).toLocaleTimeString()} {gap.endedAt ? `to ${new Date(gap.endedAt).toLocaleTimeString()}` : 'and continuing'}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
