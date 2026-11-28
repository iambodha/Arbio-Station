import { describe, expect, it } from 'vitest';
import type { ServerEvent, SessionSnapshot, TranscriptItem } from '@arbio-station/voice-contracts';
import { generatedOutputItemIds, PostStopSuppression, resolvePostStopSuppression } from './postStopSuppression';
import { uint8ArrayToBase64 } from '../media/pcm';

function audioEvent(overrides: Partial<Extract<ServerEvent, { type: 'audio' }>> = {}): Extract<ServerEvent, { type: 'audio' }> {
  return {
    type: 'audio',
    pcm: uint8ArrayToBase64(new Uint8Array(320)),
    sampleRate: 16000,
    modeEpoch: 2,
    recipient: 'guest',
    source: 'translation',
    itemId: 'item-new',
    ...overrides
  };
}

function transcriptItem(overrides: Partial<TranscriptItem> & Pick<TranscriptItem, 'id'>): TranscriptItem {
  return {
    sessionId: 'session-fixture',
    participantId: 'participant-fixture',
    role: 'human',
    kind: 'translation',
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
    mode: 'translated',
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

describe('post-stop generated-audio suppression', () => {
  it('admits a genuinely new item immediately after the ordered server stop boundary', () => {
    const suppression = new PostStopSuppression({ modeEpoch: 2, recipient: 'guest', itemIds: ['item-old'] });

    suppression.markServerStopped();

    expect(suppression.admissionFor(audioEvent({ itemId: 'item-new' }))).toEqual({ suppress: false });
    expect(suppression.admissionFor(audioEvent({ itemId: 'item-old' }))).toEqual({
      suppress: true,
      reason: 'known-interrupted-item'
    });
  });

  it('does not admit ambiguous output from time alone and accounts for suppressed items permanently', () => {
    const suppression = new PostStopSuppression({ modeEpoch: 2, recipient: 'guest', itemIds: ['item-old'] });

    expect(suppression.admissionFor(audioEvent({ itemId: 'item-ambiguous' }))).toEqual({
      suppress: true,
      reason: 'ambiguous-before-server-boundary'
    });
    // Once a chunk was deliberately suppressed, the rest of that item is not half-admitted.
    expect(suppression.admissionFor(audioEvent({ itemId: 'item-ambiguous' }))).toEqual({
      suppress: true,
      reason: 'known-interrupted-item'
    });
    // There is no wall-clock unmute: a different unknown item remains ambiguous until the
    // ordered server boundary proves post-stop emission.
    expect(suppression.admissionFor(audioEvent({ itemId: 'item-after-time' }))).toEqual({
      suppress: true,
      reason: 'ambiguous-before-server-boundary'
    });

    suppression.markServerStopped();
    expect(suppression.admissionFor(audioEvent({ itemId: 'item-new' }))).toEqual({ suppress: false });
  });

  it('does not install boundary suppression when the stop command could not be sent', () => {
    const snapshot = snapshotWithTranscript([transcriptItem({ id: 'item-old' })]);
    const resolved = resolvePostStopSuppression({
      sendSucceeded: false,
      snapshot,
      recipient: 'guest',
      playbackItemIds: [],
      existing: null
    });

    // After a reconnect there is no unsatisfiable server-boundary wait; normal admission
    // logic is free to accept a genuinely new response.
    expect(resolved).toBeNull();
  });

  it('preserves a pending same-recipient same-epoch suppression across repeated clicks', () => {
    const snapshot = snapshotWithTranscript([transcriptItem({ id: 'item-old' })]);
    const first = new PostStopSuppression({ modeEpoch: 2, recipient: 'guest', itemIds: ['item-old'] });
    const resolved = resolvePostStopSuppression({
      sendSucceeded: true,
      snapshot,
      recipient: 'guest',
      playbackItemIds: ['item-playback'],
      existing: first
    });

    expect(resolved).toBe(first);
    expect(resolved?.boundaryPending).toBe(true);
  });

  it('is scoped to the stopped recipient and mode epoch', () => {
    const suppression = new PostStopSuppression({ modeEpoch: 2, recipient: 'guest', itemIds: ['item-old'] });

    expect(suppression.admissionFor(audioEvent({ itemId: 'item-old', recipient: 'human' }))).toEqual({ suppress: false });
    expect(suppression.admissionFor(audioEvent({ itemId: 'item-old', modeEpoch: 3 }))).toEqual({ suppress: false });
  });

  it('collects only current-epoch generated output for the stopped recipient', () => {
    const snapshot = snapshotWithTranscript([
      transcriptItem({ id: 'include-translation' }),
      transcriptItem({ id: 'include-assistant', kind: 'assistant', role: 'arbio-station' }),
      transcriptItem({ id: 'exclude-other-recipient', recipient: 'human' }),
      transcriptItem({ id: 'exclude-old-epoch', modeEpoch: 1 }),
      transcriptItem({ id: 'exclude-original', kind: 'original' })
    ]);

    expect(generatedOutputItemIds(snapshot, 'guest')).toEqual(['include-translation', 'include-assistant']);
  });
  it('treats untagged pre-boundary audio as ambiguous without inventing item linkage', () => {
    const suppression = new PostStopSuppression({ modeEpoch: 2, recipient: 'guest', itemIds: ['item-old'] });
    const untagged = audioEvent();
    delete untagged.itemId;

    expect(suppression.admissionFor(untagged)).toEqual({
      suppress: true,
      reason: 'ambiguous-before-server-boundary'
    });
    suppression.markServerStopped();
    expect(suppression.admissionFor(untagged)).toEqual({ suppress: false });
  });

});
