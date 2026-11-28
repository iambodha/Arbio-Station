import { describe, expect, it, vi } from 'vitest';
import type { SessionSnapshot, TranscriptItem } from '@arbio-station/voice-contracts';
import { PlaybackController } from '../media/playback';
import { markPlaybackTransportLoss } from './playbackTransportLoss';

function transcriptItem(id: string, overrides: Partial<TranscriptItem> = {}): TranscriptItem {
  return {
    id,
    sessionId: 'session-fixture',
    participantId: 'participant-fixture',
    role: 'arbio-station',
    kind: 'assistant',
    language: 'en',
    text: 'fixture text',
    timestamp: '2026-01-01T00:00:00.000Z',
    sourceIds: [],
    revision: 0,
    delivery: 'generated',
    recipient: 'guest',
    provider: 'fixture-provider',
    modeEpoch: 2,
    final: false,
    ...overrides
  };
}

function snapshotWithTranscript(transcript: TranscriptItem[]): SessionSnapshot {
  return {
    id: 'session-fixture',
    unitId: 'unit-fixture',
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'active',
    mode: 'ai',
    modeEpoch: 2,
    version: 1,
    language: 'en',
    humanLanguage: 'de',
    transport: 'local',
    participants: [],
    transcript,
    cards: [],
    gaps: [],
    providers: [],
    demo: true
  };
}

describe('playback transport-loss marking', () => {
  it('caps pending playback evidence and current-epoch generated transcript items for the affected recipient', () => {
    const playback = new PlaybackController({ onState: () => undefined, onAcknowledgement: () => undefined });
    const transportLoss = vi.spyOn(playback, 'noteTransportLoss');
    const itemLoss = vi.spyOn(playback, 'noteItemTransportLoss');
    const snapshot = snapshotWithTranscript([
      transcriptItem('current-generated'),
      transcriptItem('other-recipient', { recipient: 'human' }),
      transcriptItem('older-epoch', { modeEpoch: 1 }),
      transcriptItem('original-input', { kind: 'original', role: 'guest' })
    ]);

    markPlaybackTransportLoss(playback, snapshot, 'guest');

    expect(transportLoss).toHaveBeenCalledTimes(1);
    expect(itemLoss).toHaveBeenCalledTimes(1);
    expect(itemLoss).toHaveBeenCalledWith('current-generated');
  });
});
