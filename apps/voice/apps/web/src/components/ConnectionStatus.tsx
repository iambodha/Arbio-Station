import { RefreshCw } from 'lucide-react';
import type { ConnectionState, MicrophoneState, PlaybackState } from '@arbio-station/voice-client/lib/sessionReducer';

function connectionText(connection: ConnectionState): string {
  if (connection === 'connected') return 'Connected';
  if (connection === 'connecting') return 'Connecting';
  if (connection === 'authenticating') return 'Authenticating';
  if (connection === 'reconnecting') return 'Reconnecting';
  if (connection === 'disconnected') return 'Disconnected';
  if (connection === 'closed') return 'Closed';
  return 'Not connected';
}

function microphoneText(state: MicrophoneState): string {
  if (state === 'capturing') return 'microphone on';
  if (state === 'muted') return 'microphone muted';
  if (state === 'acquiring') return 'starting microphone';
  if (state === 'denied') return 'microphone denied';
  if (state === 'unavailable') return 'microphone unavailable';
  if (state === 'stopped') return 'microphone stopped';
  return 'microphone off';
}

export function ConnectionStatus({
  connection,
  reconnectAttempt,
  microphone,
  playback,
  onReconnect,
  compact = false
}: {
  connection: ConnectionState;
  reconnectAttempt: number;
  microphone?: MicrophoneState;
  playback?: PlaybackState;
  onReconnect: () => void;
  compact?: boolean;
}) {
  const troubled = connection === 'disconnected' || connection === 'reconnecting';
  return (
    <div className={troubled ? 'connection-status degraded' : 'connection-status'} aria-live="polite">
      <span className={`connection-dot state-${connection}`} aria-hidden="true" />
      <strong>{connectionText(connection)}</strong>
      {connection === 'reconnecting' && reconnectAttempt > 0 ? <span>attempt {reconnectAttempt}</span> : null}
      {microphone && !compact ? <span>{microphoneText(microphone)}</span> : null}
      {playback === 'blocked' ? <span className="status-text warning">sound needs a user action</span> : null}
      {troubled ? (
        <>
          <span className="status-text warning">Earlier conversation is preserved; very recent speech may be missing.</span>
          <button type="button" className="button secondary small-button" onClick={onReconnect}>
            <RefreshCw aria-hidden="true" size={15} />
            Retry now
          </button>
        </>
      ) : null}
    </div>
  );
}
