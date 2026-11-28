import type { CSSProperties } from 'react';
import { Mic, MicOff, PhoneOff, Square } from 'lucide-react';
import type { MicrophoneState } from '@arbio-station/voice-client/lib/sessionReducer';

function microphoneStatus(state: MicrophoneState): string {
  if (state === 'capturing') return 'Listening. The activity meter moves only when input is measured.';
  if (state === 'muted') return 'Muted. Microphone capture and room publication are off.';
  if (state === 'acquiring') return 'Requesting microphone permission…';
  if (state === 'denied') return 'Microphone permission was denied. You can retry or type instead.';
  if (state === 'unavailable') return 'No usable microphone is available. You can type instead.';
  if (state === 'stopped') return 'Microphone stopped.';
  return 'Microphone is off. Start it when you are ready to speak.';
}

export function MediaControls({
  microphone,
  inputLevel,
  disabled,
  onStart,
  onMutedChange,
  onStopSpeaking,
  onEnd
}: {
  microphone: MicrophoneState;
  inputLevel: number;
  disabled: boolean;
  onStart: () => Promise<void>;
  onMutedChange: (muted: boolean) => void;
  onStopSpeaking: () => void;
  onEnd: () => Promise<void>;
}) {
  const active = microphone === 'capturing' || microphone === 'muted';
  const muted = microphone === 'muted';
  const meterStyle = { '--input-level': Math.max(0, Math.min(1, inputLevel)) } as CSSProperties;

  return (
    <section className="media-controls" aria-labelledby="microphone-controls-title">
      <h2 id="microphone-controls-title" className="visually-hidden">Microphone and session controls</h2>
      <div className="microphone-stage">
        {!active ? (
          <button
            type="button"
            className="microphone-button start"
            disabled={disabled || microphone === 'acquiring'}
            onClick={() => void onStart()}
            aria-label={microphone === 'denied' || microphone === 'unavailable' ? 'Retry microphone' : 'Start microphone'}
          >
            <Mic aria-hidden="true" size={34} />
            <span>{microphone === 'acquiring' ? 'Starting…' : microphone === 'denied' || microphone === 'unavailable' ? 'Retry microphone' : 'Start microphone'}</span>
          </button>
        ) : (
          <button
            type="button"
            className={muted ? 'microphone-button muted' : 'microphone-button capturing'}
            style={meterStyle}
            onClick={() => onMutedChange(!muted)}
            aria-pressed={muted}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            disabled={disabled}
          >
            {muted ? <MicOff aria-hidden="true" size={34} /> : <Mic aria-hidden="true" size={34} />}
            <span>{muted ? 'Muted' : 'Listening'}</span>
          </button>
        )}
        <div className="input-meter" aria-hidden={microphone !== 'capturing'}>
          <span style={{ width: `${Math.round(inputLevel * 100)}%` }} />
        </div>
        <p className="media-state-text">{microphoneStatus(microphone)}</p>
      </div>
      <div className="session-control-row" aria-label="Session controls">
        <button type="button" className="button secondary" onClick={onStopSpeaking} disabled={disabled}>
          <Square aria-hidden="true" size={16} />
          Stop speaking
        </button>
        <button type="button" className="button danger" onClick={() => void onEnd()} disabled={disabled}>
          <PhoneOff aria-hidden="true" size={16} />
          End session
        </button>
      </div>
    </section>
  );
}
