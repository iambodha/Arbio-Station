import type { SessionController } from '@arbio-station/voice-client/lib/useSessionController';
import { guestHumanPresenceCopy, translatedModeAvailable } from '@arbio-station/voice-client/lib/routing';
import { CaptionList } from './CaptionList';
import { CaseReviewCard } from './CaseReviewCard';
import { ConnectionStatus } from './ConnectionStatus';
import { LanguagePair } from './LanguagePair';
import { MediaControls } from './MediaControls';
import { OriginalAudioPlayer } from './OriginalAudioPlayer';
import { SourceCards } from './SourceCards';
import { TypedInput } from './TypedInput';

export function GuestView({ controller }: { controller: SessionController }) {
  const { state, actions } = controller;
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  const ended = snapshot.status === 'ended';
  const humanPresenceCopy = guestHumanPresenceCopy(snapshot);
  const sameLanguage = !translatedModeAvailable(snapshot.language, snapshot.humanLanguage);

  return (
    <div className="guest-layout">
      <ConnectionStatus
        connection={state.connection}
        reconnectAttempt={state.reconnectAttempt}
        microphone={state.microphone}
        playback={state.playback}
        onReconnect={actions.reconnectNow}
        compact
      />

      <LanguagePair snapshot={snapshot} />

      {state.playback === 'blocked' && !ended ? (
        <div className="notice-block warning-block" role="alert">
          <p>Your browser blocked sound playback. Nothing has been marked as played.</p>
          <button type="button" className="button primary" onClick={() => void actions.unlockPlayback()}>Enable sound</button>
        </div>
      ) : null}

      <MediaControls
        microphone={state.microphone}
        inputLevel={state.inputLevel}
        disabled={ended}
        onStart={actions.startMicrophone}
        onMutedChange={actions.setMuted}
        onStopSpeaking={actions.stopSpeaking}
        onEnd={actions.endSession}
      />

      {snapshot.mode === 'translated' ? (
        <div className="mode-note">
          <p>
            {sameLanguage
              ? 'Guest and support use the same language, so there is no interpreted audio path. Use Human direct or enable the original voice below.'
              : `${humanPresenceCopy} The untranslated original is optional and off unless you enable it.`}
          </p>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={state.originalsEnabled}
              onChange={(event) => actions.setOriginalsEnabled(event.target.checked)}
              disabled={ended}
            />
            Also hear the original voice
          </label>
        </div>
      ) : null}
      {snapshot.mode === 'direct' ? <p className="mode-note">{humanPresenceCopy}</p> : null}
      {snapshot.mode !== 'ai' ? (
        <OriginalAudioPlayer stream={controller.remoteOriginalStream} audible={controller.originalAudible} transport={snapshot.transport} peerState={state.peer} />
      ) : null}

      <SourceCards cards={snapshot.cards} compact />

      <section className="captions-panel guest-captions" aria-labelledby="guest-captions-title">
        <h2 id="guest-captions-title">Captions</h2>
        <CaptionList items={snapshot.transcript} compact />
      </section>

      <TypedInput disabled={ended || state.connection !== 'connected'} demo={snapshot.demo} onSend={actions.sendTypedText} />

      <CaseReviewCard
        draft={state.caseDraft}
        guestTickets={state.guestTickets}
        disabled={ended}
        onUpdateDraft={actions.updateCaseDraft}
        onUploadPhoto={actions.uploadCasePhoto}
        onSubmitDraft={actions.submitCaseDraft}
      />

      {ended ? <div className="ended-state" role="status">Session ended. Microphone, playback and original-audio connections are stopped.</div> : null}
    </div>
  );
}
