import type { SessionController } from '@arbio-station/voice-client/lib/useSessionController';
import { canManageDocuments } from '@arbio-station/voice-client/lib/routing';
import { CaptionList } from './CaptionList';
import { ConnectionStatus } from './ConnectionStatus';
import { DocumentsPanel } from './DocumentsPanel';
import { ExportTranscriptButton } from './ExportButton';
import { GuidancePanel } from './GuidancePanel';
import { LanguagePair } from './LanguagePair';
import { MediaControls } from './MediaControls';
import { OriginalAudioPlayer } from './OriginalAudioPlayer';
import { SourceCards } from './SourceCards';
import { TicketsPanel } from './TicketsPanel';
import { TypedInput } from './TypedInput';
import { WorkflowTraceCanvas } from './WorkflowTraceCanvas';

export function HumanView({ controller }: { controller: SessionController }) {
  const { state, actions } = controller;
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  const ended = snapshot.status === 'ended';

  const liveTicketSignal = state.traceSteps.filter(
    (s) => (s.stage === 'ticket-intake' || s.stage === 'human-action') && s.status !== 'running'
  ).length;

  return (
    <div className="human-layout">
      <section className="panel human-primary-panel" aria-labelledby="human-session-title">
        <div className="panel-heading">
          <div>
            <h2 id="human-session-title">Human support join</h2>
            <p className="muted-text">Original speech, translations and delivery evidence remain labelled. Arbio Station does not answer in direct or translated human modes.</p>
          </div>
          <LanguagePair snapshot={snapshot} />
        </div>

        <ConnectionStatus
          connection={state.connection}
          reconnectAttempt={state.reconnectAttempt}
          microphone={state.microphone}
          playback={state.playback}
          onReconnect={actions.reconnectNow}
        />

        {state.playback === 'blocked' && !ended ? (
          <div className="notice-block warning-block" role="alert">
            <p>Browser autoplay blocked generated or translated playback. It has not been acknowledged as rendered.</p>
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
          <label className="toggle-row originals-toggle">
            <input
              type="checkbox"
              checked={state.originalsEnabled}
              onChange={(event) => actions.setOriginalsEnabled(event.target.checked)}
              disabled={ended}
            />
            Hear the untranslated guest original in addition to translation (off by default)
          </label>
        ) : null}
        {snapshot.mode !== 'ai' ? (
          <OriginalAudioPlayer stream={controller.remoteOriginalStream} audible={controller.originalAudible} transport={snapshot.transport} peerState={state.peer} />
        ) : (
          <p className="mode-note">Arbio Station is currently responsible for guest conversation. Human call audio remains disconnected until a human mode is selected.</p>
        )}

        <SourceCards cards={snapshot.cards} />
      </section>

      <section className="panel" aria-labelledby="human-captions-title">
        <h2 id="human-captions-title">Conversation record</h2>
        <CaptionList items={snapshot.transcript} showDeliveryEvidence />
      </section>

      <TypedInput disabled={ended || state.connection !== 'connected'} demo={snapshot.demo} onSend={actions.sendTypedText} />

      <GuidancePanel guidance={state.guidance} snapshot={snapshot} onRefresh={actions.refreshGuidance} />

      <WorkflowTraceCanvas
        steps={state.traceSteps}
        onRefresh={actions.refreshTrace}
        onClear={actions.clearTrace}
        collapsible
        defaultCollapsed
      />

      <TicketsPanel sessionId={controller.sessionId} token={controller.token} canApproveKb={false} liveSignal={liveTicketSignal} />

      <section className="panel" aria-labelledby="human-evidence-title">
        <h2 id="human-evidence-title">Evidence export</h2>
        <p className="muted-text">Exports observed originals, renditions, playback states and known gaps. It is not proof that a participant heard or understood audio.</p>
        <ExportTranscriptButton sessionId={controller.sessionId} token={controller.token} />
      </section>

      <DocumentsPanel sessionId={controller.sessionId} token={controller.token} canManage={canManageDocuments(controller.role)} />

      {ended ? <div className="ended-state" role="status">Session ended. Media and provider work have been stopped locally.</div> : null}
    </div>
  );
}
