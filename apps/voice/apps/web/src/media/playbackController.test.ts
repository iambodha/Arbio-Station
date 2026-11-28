import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerEvent } from '@arbio-station/voice-contracts';
import { uint8ArrayToBase64 } from './pcm';
import { PlaybackController, type PlaybackDelivery } from './playback';
import type { PlaybackState } from '../lib/sessionReducer';

class FakeBuffer {
  readonly duration: number;
  constructor(length: number, sampleRate: number) {
    this.duration = length / sampleRate;
  }
  copyToChannel(): void {}
}

class FakeSource {
  onended: (() => void) | null = null;
  buffer: FakeBuffer | null = null;
  startCalls = 0;
  stopCalls = 0;
  connect(): void {}
  disconnect(): void {}
  start(): void { this.startCalls += 1; }
  stop(): void {
    this.stopCalls += 1;
    this.onended?.();
  }
}

class FakePlaybackAudioContext {
  static instances: FakePlaybackAudioContext[] = [];
  state: 'running' | 'closed' = 'running';
  currentTime = 0;
  readonly sampleRate = 48_000;
  readonly destination = {};
  readonly sources: FakeSource[] = [];
  closeCalls = 0;

  constructor() {
    FakePlaybackAudioContext.instances.push(this);
  }
  addEventListener(): void {}
  async resume(): Promise<void> {}
  createBuffer(_channels: number, length: number, sampleRate: number): FakeBuffer {
    return new FakeBuffer(length, sampleRate);
  }
  createBufferSource(): FakeSource {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
  }
}

function audioEvent(modeEpoch = 4, itemId = 'fixture-item'): Extract<ServerEvent, { type: 'audio' }> {
  return {
    type: 'audio',
    pcm: uint8ArrayToBase64(new Uint8Array(320)),
    sampleRate: 16000,
    modeEpoch,
    recipient: 'guest',
    source: 'translation',
    itemId
  };
}

function controllerWithAcknowledgements(acknowledgements: Array<[string, PlaybackDelivery]>, states?: PlaybackState[]): PlaybackController {
  return new PlaybackController({
    onState: (state) => states?.push(state),
    onAcknowledgement: (id, delivery) => acknowledgements.push([id, delivery])
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakePlaybackAudioContext.instances = [];
});

describe('playback cancellation and cleanup', () => {
  it('does not decode/schedule stale-epoch output', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(3))).toBe('rejected-stale-epoch');
    expect(FakePlaybackAudioContext.instances).toHaveLength(0);
    expect(acknowledgements).toHaveLength(0);
  });

  it('acknowledges a started cancellation as partial and disposes idempotently', async () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const states: PlaybackState[] = [];
    const controller = controllerWithAcknowledgements(acknowledgements, states);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4))).toBe('queued');
    const context = FakePlaybackAudioContext.instances[0];
    expect(context?.sources).toHaveLength(1);
    if (context) context.currentTime = 0.1;
    controller.stopAll(true);
    expect(acknowledgements).toEqual([['fixture-item', 'partial']]);

    await controller.dispose();
    await controller.dispose();
    expect(context?.closeCalls).toBe(1);
    expect(states.at(-1)).toBe('idle');
  });

  it('acknowledges cancellation before the scheduled start as interrupted', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4))).toBe('queued');
    controller.stopAll(true);
    expect(acknowledgements).toEqual([['fixture-item', 'interrupted']]);
  });

  it('never treats transcript finality as proof that generated audio ended', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4, 'item-multi'))).toBe('queued');
    expect(controller.enqueue(audioEvent(4, 'item-multi'))).toBe('queued');
    const context = FakePlaybackAudioContext.instances[0];
    expect(context?.sources).toHaveLength(2);

    context?.sources[0]?.onended?.();
    expect(acknowledgements).toEqual([['item-multi', 'partial']]);
    context?.sources[1]?.onended?.();

    // Even after every currently known chunk has drained, final text is not an
    // end-of-audio marker: trailing S2S audio can still carry the same item ID.
    controller.markItemEndBoundary('item-multi');
    expect(acknowledgements).toEqual([['item-multi', 'partial']]);
  });

  it('keeps boundary-first then late-chunk playback partial without real end-of-audio evidence', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4, 'item-late'))).toBe('queued');
    const context = FakePlaybackAudioContext.instances[0];
    context?.sources[0]?.onended?.();
    controller.markItemEndBoundary('item-late');
    expect(acknowledgements).toEqual([['item-late', 'partial']]);

    // This is the provider/ordering race from the review: a trailing chunk arrives
    // after transcript finality. Its drain still cannot prove that no further chunk
    // will follow because the protocol exposes neither an end marker nor a sequence.
    expect(controller.enqueue(audioEvent(4, 'item-late'))).toBe('queued');
    context?.sources[1]?.onended?.();
    expect(acknowledgements).toEqual([['item-late', 'partial']]);
  });

  it('uses real end-of-audio evidence plus drain as the only path to rendered', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4, 'item-ended'))).toBe('queued');
    controller.markItemEndBoundary('item-ended');
    controller.markItemAudioEnd('item-ended');
    // The explicit marker alone is not enough; the PCM must actually drain.
    expect(acknowledgements).toEqual([]);

    FakePlaybackAudioContext.instances[0]?.sources[0]?.onended?.();
    expect(acknowledgements).toEqual([['item-ended', 'rendered']]);
  });

  it('caps transport-blackout items at partial even when later chunks and an end marker arrive', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4, 'item-blackout'))).toBe('queued');
    expect(controller.enqueue(audioEvent(4, 'item-blackout'))).toBe('queued');
    const context = FakePlaybackAudioContext.instances[0];
    context?.sources[0]?.onended?.();
    expect(acknowledgements).toEqual([['item-blackout', 'partial']]);

    controller.noteTransportLoss();
    context?.sources[1]?.onended?.();
    controller.markItemAudioEnd('item-blackout');
    expect(acknowledgements).toEqual([['item-blackout', 'partial']]);
  });

  it('marks pending-but-unheard blackout items as loss-affected before they drain', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4, 'item-pending-blackout'))).toBe('queued');
    expect(controller.itemIdsWithPlaybackEvidence()).toContain('item-pending-blackout');
    controller.noteTransportLoss();

    FakePlaybackAudioContext.instances[0]?.sources[0]?.onended?.();
    controller.markItemAudioEnd('item-pending-blackout');
    expect(acknowledgements).toEqual([['item-pending-blackout', 'partial']]);
  });

  it('caps transcript-known blackout items even when their first chunk arrives only after reconnect', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    // The transcript item was visible before disconnect, but no chunk had reached this
    // client yet. Because generation may have overlapped the unreplayed blackout, later
    // chunks still cannot add up to complete-render evidence.
    controller.noteItemTransportLoss('item-transcript-blackout');
    expect(controller.enqueue(audioEvent(4, 'item-transcript-blackout'))).toBe('queued');
    FakePlaybackAudioContext.instances[0]?.sources[0]?.onended?.();
    controller.markItemAudioEnd('item-transcript-blackout');

    expect(acknowledgements).toEqual([['item-transcript-blackout', 'partial']]);
  });

  it('accounts deliberately suppressed post-stop audio as interrupted and never upgrades it', () => {
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);

    controller.noteItemSuppressed('item-suppressed');
    controller.noteItemSuppressed('item-suppressed');
    controller.markItemAudioEnd('item-suppressed');

    expect(acknowledgements).toEqual([['item-suppressed', 'interrupted']]);
  });

  it('does not upgrade a stopped multi-chunk item to rendered when a later boundary arrives', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4, 'item-stop'))).toBe('queued');
    expect(controller.enqueue(audioEvent(4, 'item-stop'))).toBe('queued');
    const context = FakePlaybackAudioContext.instances[0];
    context?.sources[0]?.onended?.();
    expect(acknowledgements).toEqual([['item-stop', 'partial']]);

    // The second chunk had not started; because the first chunk did render, the item
    // remains partial rather than falsely interrupted-from-nothing or rendered.
    controller.stopAll(true);
    controller.markItemEndBoundary('item-stop');
    controller.markItemAudioEnd('item-stop');
    expect(acknowledgements).toEqual([['item-stop', 'partial']]);
  });

  it('scopes epoch cancellation to matching playback without touching other epochs', () => {
    vi.stubGlobal('AudioContext', FakePlaybackAudioContext);
    const acknowledgements: Array<[string, PlaybackDelivery]> = [];
    const controller = controllerWithAcknowledgements(acknowledgements);
    controller.setModeEpoch(4);

    expect(controller.enqueue(audioEvent(4, 'item-current'))).toBe('queued');
    controller.cancelEpoch(4);
    expect(acknowledgements).toEqual([['item-current', 'interrupted']]);
  });
});
