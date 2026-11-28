import { describe, expect, it } from 'vitest';
import type { ServerEvent } from '@arbio-station/voice-contracts';
import { uint8ArrayToBase64 } from './pcm';
import { cancellationDelivery, validatePlaybackEvent } from './playback';

function audioEvent(overrides: Partial<Extract<ServerEvent, { type: 'audio' }>> = {}): Extract<ServerEvent, { type: 'audio' }> {
  return {
    type: 'audio',
    pcm: uint8ArrayToBase64(new Uint8Array(320)),
    sampleRate: 16000,
    modeEpoch: 4,
    recipient: 'guest',
    source: 'translation',
    itemId: 'fixture-item',
    ...overrides
  };
}

describe('playback admission invariants', () => {
  it('rejects stale epochs before decode or playback', () => {
    expect(validatePlaybackEvent({ event: audioEvent({ modeEpoch: 3 }), currentModeEpoch: 4, sessionActive: true })).toBe('rejected-stale-epoch');
    expect(validatePlaybackEvent({ event: audioEvent({ modeEpoch: 4 }), currentModeEpoch: 4, sessionActive: true })).toBe('queued');
  });

  it('rejects ended-session, invalid-rate, empty and oversize audio honestly', () => {
    expect(validatePlaybackEvent({ event: audioEvent(), currentModeEpoch: 4, sessionActive: false })).toBe('rejected-inactive');
    expect(validatePlaybackEvent({ event: audioEvent({ sampleRate: 4_000 }), currentModeEpoch: 4, sessionActive: true })).toBe('rejected-rate');
    expect(validatePlaybackEvent({ event: audioEvent({ pcm: '' }), currentModeEpoch: 4, sessionActive: true })).toBe('rejected-empty');
    expect(validatePlaybackEvent({ event: audioEvent(), currentModeEpoch: 4, sessionActive: true, maxBytes: 10 })).toBe('rejected-too-large');
  });

  it('classifies cancellation by whether rendering had started', () => {
    expect(cancellationDelivery(false)).toBe('interrupted');
    expect(cancellationDelivery(true)).toBe('partial');
  });
});
