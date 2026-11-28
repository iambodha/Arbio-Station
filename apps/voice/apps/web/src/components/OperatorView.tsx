import { PhoneOff } from 'lucide-react';
import type { Role } from '@arbio-station/voice-protocol';
import type { SessionController } from '@arbio-station/voice-client/lib/useSessionController';
import type { AccessReady } from '@arbio-station/voice-client/lib/auth';
import { canManageDocuments, translatedModeAvailable } from '@arbio-station/voice-client/lib/routing';
import { CaptionList } from './CaptionList';
import { ConnectionStatus } from './ConnectionStatus';
import { DocumentsPanel } from './DocumentsPanel';
import { ExportTranscriptButton } from './ExportButton';
import { GuestDevicePreview } from './GuestDevicePreview';
import { GuidancePanel } from './GuidancePanel';
import { InviteLinks } from './InviteLinks';
import { ModeControl } from './ModeControl';
import { NewSessionControl } from './NewSessionControl';
import { OperatorDiagnostics } from './OperatorDiagnostics';
import { TicketsPanel } from './TicketsPanel';
import { WorkflowTraceCanvas } from './WorkflowTraceCanvas';

export function OperatorView({ controller, createdLinks, onSessionCreated }: { controller: SessionController; createdLinks: Record<Role, string> | null; onSessionCreated: (access: AccessReady, links: Record<Role, string>) => void }) {
  const { state, actions } = controller;
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  const ended = snapshot.status === 'ended';

  const liveTicketSignal = state.traceSteps.filter(
    (s) => (s.stage === 'ticket-intake' || s.stage === 'human-action') && s.status !== 'running'
  ).length;

  return (
    <div className="operator-layout">
      <aside className="operator-sidebar">
        <GuestDevicePreview snapshot={snapshot} />
        <InviteLinks links={createdLinks} />
        <NewSessionControl onCreated={onSessionCreated} endCurrentSession={actions.endSession} />
        <section className="panel" aria-labelledby="operator-session-actions-title">
          <h2 id="operator-session-actions-title">Session actions</h2>
          <ConnectionStatus
            connection={state.connection}
            reconnectAttempt={state.reconnectAttempt}
            playback={state.playback}
            onReconnect={actions.reconnectNow}
          />
          <div className="button-column">
            <button type="button" className="button secondary" onClick={actions.stopSpeaking} disabled={ended}>
              Stop current speech
            </button>
            <button type="button" className="button danger" onClick={() => void actions.endSession()} disabled={ended}>
              <PhoneOff aria-hidden="true" size={16} />
              End session and clean up media
            </button>
          </div>
          {ended ? <p className="ended-state compact-ended" role="status">Session ended. Cleanup is idempotent and media is stopped.</p> : null}
        </section>
      </aside>

      <div className="operator-workspace">
        <ModeControl mode={snapshot.mode} disabled={ended} translatedAvailable={translatedModeAvailable(snapshot.language, snapshot.humanLanguage)} onChange={actions.changeMode} />

        <WorkflowTraceCanvas steps={state.traceSteps} onRefresh={actions.refreshTrace} onClear={actions.clearTrace} />

        <TicketsPanel sessionId={controller.sessionId} token={controller.token} canApproveKb={true} liveSignal={liveTicketSignal} />

        <section className="panel" aria-labelledby="operator-transcript-title">
          <div className="panel-heading">
            <div>
              <h2 id="operator-transcript-title">Observable conversation</h2>
              <p className="muted-text">Originals, translations, corrections, playback delivery and notices remain distinct. Superseded evidence is retained here.</p>
            </div>
            <ExportTranscriptButton sessionId={controller.sessionId} token={controller.token} />
          </div>
          <CaptionList items={snapshot.transcript} includeSuperseded showDeliveryEvidence />
        </section>

        <GuidancePanel guidance={state.guidance} snapshot={snapshot} onRefresh={actions.refreshGuidance} />
        <DocumentsPanel sessionId={controller.sessionId} token={controller.token} canManage={canManageDocuments(controller.role)} />
        <OperatorDiagnostics snapshot={snapshot} connection={state.connection} reconnectAttempt={state.reconnectAttempt} peerState={state.peer} lastError={state.lastError} />
      </div>
    </div>
  );
}
