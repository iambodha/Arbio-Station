import { useEffect, useRef, useState } from 'react';
import { Ear, VolumeX } from 'lucide-react';
import type { PeerState } from '@arbio-station/voice-client/lib/sessionReducer';

export function OriginalAudioPlayer({
  stream,
  audible,
  transport,
  peerState
}: {
  stream: MediaStream | null;
  audible: boolean;
  transport: 'local' | 'vonage';
  peerState: PeerState;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (transport !== 'local') return;
    const audio = audioRef.current;
    if (!audio) return;
    if (!stream) {
      audio.srcObject = null;
      setBlocked(false);
      return;
    }
    if (audio.srcObject !== stream) audio.srcObject = stream;
    if (!audible) {
      audio.pause();
      setBlocked(false);
      return;
    }
    audio.volume = 0.75;
    audio.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
  }, [stream, audible, transport]);

  useEffect(() => () => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.srcObject = null;
    }
  }, []);

  const retry = (): void => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
  };

  const stateText = peerState === 'connected'
    ? audible ? 'Original audio is audible.' : 'Original audio is connected but not audible.'
    : peerState === 'connecting' ? 'Original audio is connecting.' : 'Original audio is not connected.';

  return (
    <div className="original-audio-control" aria-live="polite">
      {transport === 'local' ? <audio ref={audioRef} aria-label="Remote original audio" /> : null}
      <div className="original-audio-label">
        {audible ? <Ear aria-hidden="true" size={16} /> : <VolumeX aria-hidden="true" size={16} />}
        <span>{stateText}</span>
      </div>
      {blocked && audible ? (
        <button type="button" className="button secondary small-button" onClick={retry}>
          Enable original audio
        </button>
      ) : null}
      {blocked && audible ? <span className="status-text warning">Browser autoplay blocked the original stream; it has not been marked as heard.</span> : null}
    </div>
  );
}
