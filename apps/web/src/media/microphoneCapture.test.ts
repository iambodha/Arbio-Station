import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MicrophoneState } from '../lib/sessionReducer';
import { MicrophoneCapture } from './microphoneCapture';

class FakeTrack {
  enabled = true;
  readyState: 'live' | 'ended' = 'live';
  stopCalls = 0;
  private readonly listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  fireEnded(): void {
    this.readyState = 'ended';
    for (const listener of this.listeners.get('ended') ?? []) listener();
  }

  stop(): void {
    this.stopCalls += 1;
    if (this.readyState === 'live') this.readyState = 'ended';
  }
}

class FakeMediaStream {
  constructor(private readonly tracks: FakeTrack[]) {}
  getAudioTracks(): FakeTrack[] { return this.tracks; }
  getTracks(): FakeTrack[] { return this.tracks; }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  readonly sampleRate = 48_000;
  readonly destination = {};
  state: 'running' | 'closed' = 'running';
  closeCalls = 0;
  readonly audioWorklet = { addModule: vi.fn(() => Promise.resolve()) };
  readonly sources: { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  readonly gains: { gain: { value: number }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  async resume(): Promise<void> {}
  createMediaStreamSource(): { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> } {
    const node = { connect: vi.fn(), disconnect: vi.fn() };
    this.sources.push(node);
    return node;
  }
  createGain(): { gain: { value: number }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> } {
    const node = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
    this.gains.push(node);
    return node;
  }
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
  }
}

class FakeWorkletNode {
  static instances: FakeWorkletNode[] = [];
  readonly port: { onmessage: ((event: MessageEvent<ArrayBuffer>) => void) | null } = { onmessage: null };
  connectCalls = 0;
  disconnectCalls = 0;

  constructor() {
    FakeWorkletNode.instances.push(this);
  }
  connect(): void { this.connectCalls += 1; }
  disconnect(): void { this.disconnectCalls += 1; }
}

function installBrowserMocks(firstTrack: FakeTrack, ...additionalTracks: FakeTrack[]): { getUserMedia: ReturnType<typeof vi.fn> } {
  const tracks = [firstTrack, ...additionalTracks];
  const streams = tracks.map((track) => new FakeMediaStream([track]));
  let nextStream = 0;
  const getUserMedia = vi.fn(() => {
    const stream = streams[Math.min(nextStream, streams.length - 1)];
    nextStream += 1;
    return Promise.resolve(stream);
  });
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia }
  });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  return { getUserMedia };
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeAudioContext.instances = [];
  FakeWorkletNode.instances = [];
});

describe('microphone capture lifecycle cleanup', () => {
  it('stops the single stream, disconnects the graph, closes its context and is idempotent', async () => {
    const track = new FakeTrack();
    installBrowserMocks(track);
    const states: MicrophoneState[] = [];
    const capture = new MicrophoneCapture({
      onFrame: () => undefined,
      onActivity: () => undefined,
      onState: (state) => states.push(state),
      onError: () => undefined
    });

    await capture.start();
    expect(states).toContain('acquiring');
    expect(states).toContain('capturing');
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(FakeWorkletNode.instances).toHaveLength(1);

    await capture.stop();
    await capture.stop();

    expect(track.stopCalls).toBe(1);
    expect(FakeAudioContext.instances[0]?.closeCalls).toBe(1);
    expect(FakeWorkletNode.instances[0]?.disconnectCalls).toBe(1);
    expect(states.at(-1)).toBe('stopped');
  });

  it('reacquires a dead ended microphone stream when retry is requested', async () => {
    const firstTrack = new FakeTrack();
    const replacementTrack = new FakeTrack();
    const { getUserMedia } = installBrowserMocks(firstTrack, replacementTrack);
    const states: MicrophoneState[] = [];
    const errors: string[] = [];
    const capture = new MicrophoneCapture({
      onFrame: () => undefined,
      onActivity: () => undefined,
      onState: (state) => states.push(state),
      onError: (error) => errors.push(error.code)
    });

    await capture.start();
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    firstTrack.fireEnded();
    expect(states).toContain('unavailable');
    expect(errors).toContain('microphone-ended');
    expect(capture.stateStream).toBeNull();
    capture.setMuted(true);
    expect(states.at(-1)).toBe('unavailable');
    capture.setMuted(false);

    await capture.start();

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(FakeAudioContext.instances).toHaveLength(2);
    expect(FakeAudioContext.instances[0]?.closeCalls).toBe(1);
    expect(FakeWorkletNode.instances[0]?.disconnectCalls).toBe(1);
    expect(FakeWorkletNode.instances).toHaveLength(2);
    expect(states.at(-1)).toBe('capturing');

    await capture.stop();
    expect(replacementTrack.stopCalls).toBe(1);
  });

  it('applies a pre-start mute to the real track and reports zero measured activity', async () => {
    const track = new FakeTrack();
    installBrowserMocks(track);
    const activities: number[] = [];
    const capture = new MicrophoneCapture({
      onFrame: () => undefined,
      onActivity: (level) => activities.push(level),
      onState: () => undefined,
      onError: () => undefined
    });

    capture.setMuted(true);
    await capture.start();
    expect(track.enabled).toBe(false);
    expect(activities).toContain(0);
    await capture.stop();
  });
});
