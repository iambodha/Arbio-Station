import type { SessionSnapshot } from '@arbio-station/voice-contracts';
import { CaptionList } from './CaptionList';
import { LanguagePair } from './LanguagePair';
import { SourceCards } from './SourceCards';

function guestParticipantState(snapshot: SessionSnapshot): string {
  const guest = snapshot.participants.find((participant) => participant.role === 'guest');
  if (!guest) return 'No guest participant is currently connected.';
  return guest.muted ? 'Guest microphone is muted.' : 'Guest participant is present; this preview does not measure device input.';
}

export function GuestDevicePreview({ snapshot }: { snapshot: SessionSnapshot }) {
  return (
    <section className="device-preview" aria-labelledby="device-preview-title">
      <div className="device-preview-header">
        <h2 id="device-preview-title">Guest device preview</h2>
        <span className="preview-badge">preview only</span>
      </div>
      <div className="device-screen">
        <div className="device-topline">
          <strong>Arbio Station</strong>
          <span>{snapshot.status === 'ended' ? 'Ended' : snapshot.mode === 'ai' ? 'Listening support' : snapshot.mode === 'direct' ? 'Human direct' : 'Human translated'}</span>
        </div>
        <LanguagePair snapshot={snapshot} />
        <p className="preview-state">{guestParticipantState(snapshot)}</p>
        <SourceCards cards={snapshot.cards} compact />
        <CaptionList items={snapshot.transcript.slice(-6)} compact announceFinals={false} emptyMessage="No guest-visible captions yet." />
      </div>
    </section>
  );
}
