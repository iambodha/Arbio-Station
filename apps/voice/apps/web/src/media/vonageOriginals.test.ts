import { afterEach, describe, expect, it, vi } from 'vitest';
import { VonageOriginals } from './vonageOriginals';
import type { PeerState } from '../lib/sessionReducer';

class FakeTrack {
  enabled = true;
  stopCalls = 0;
  stop(): void { this.stopCalls += 1; }
}

function microphoneWith(track: FakeTrack): MediaStream {
  return { getAudioTracks: () => [track as unknown as MediaStreamTrack] } as MediaStream;
}

function stubDocument(): void {
  vi.stubGlobal('document', {
    createElement: () => ({ className: '', setAttribute: () => undefined, remove: vi.fn() }),
    body: { appendChild: () => undefined }
  });
}

function callbacks() {
  const states: PeerState[] = [];
  const errors: string[] = [];
  return {
    states,
    errors,
    callbacks: {
      onState: (state: PeerState) => states.push(state),
      onError: (error: { code: string }) => errors.push(error.code)
    }
  };
}

function fakeOpenTok(connectPromise: Promise<unknown> = Promise.resolve()) {
  const publisher = {
    audioSource: null as unknown,
    publishAudioValues: [] as boolean[],
    destroyCalls: 0,
    destroy() {
      this.destroyCalls += 1;
      // Mirrors the installed OpenTok ownership behaviour: supplied track is stopped.
      (this.audioSource as FakeTrack).stop();
    },
    publishAudio(value: boolean) { this.publishAudioValues.push(value); }
  };
  const session = {
    connection: { connectionId: 'self-connection' },
    on: vi.fn(),
    connect: { promise: vi.fn(() => connectPromise) },
    publish: { promise: vi.fn(async () => undefined) },
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    unpublish: vi.fn(),
    disconnect: vi.fn(async () => undefined)
  };
  const ot = {
    initSession: vi.fn(() => session),
    initPublisher: vi.fn((_target: unknown, properties: { audioSource: unknown }) => {
      publisher.audioSource = properties.audioSource;
      return publisher;
    })
  };
  return { ot, session, publisher };
}

const credentials = { provider: 'vonage' as const, applicationId: 'dummy-app', sessionId: 'dummy-room', token: 'dummy-room-token' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Vonage original media ownership', () => {
  it('publishes and tears down a clone, never the shared Arbio Station microphone track', async () => {
    stubDocument();
    const source = new FakeTrack();
    const clone = new FakeTrack();
    const room = fakeOpenTok();
    const harness = callbacks();
    const adapter = new VonageOriginals(harness.callbacks, {
      loadOpenTok: async () => room.ot,
      cloneAudioTrack: () => clone as unknown as MediaStreamTrack
    });

    await adapter.start(credentials, microphoneWith(source));
    expect(room.publisher.audioSource).toBe(clone);
    expect(harness.states.at(-1)).toBe('connected');

    await adapter.stop();
    expect(room.publisher.destroyCalls).toBe(1);
    expect(clone.stopCalls).toBeGreaterThan(0);
    expect(source.stopCalls).toBe(0);
  });

  it('propagates mute explicitly to the clone and publisher', async () => {
    stubDocument();
    const source = new FakeTrack();
    const clone = new FakeTrack();
    const room = fakeOpenTok();
    const harness = callbacks();
    const adapter = new VonageOriginals(harness.callbacks, {
      loadOpenTok: async () => room.ot,
      cloneAudioTrack: () => clone as unknown as MediaStreamTrack
    });

    await adapter.start(credentials, microphoneWith(source));
    adapter.setMuted(true);
    expect(clone.enabled).toBe(false);
    expect(room.publisher.publishAudioValues).toEqual([false]);
    adapter.setMuted(false);
    expect(clone.enabled).toBe(true);
    expect(room.publisher.publishAudioValues).toEqual([false, true]);
    await adapter.stop();
  });

  it('does not publish when stop races a pending room connection', async () => {
    stubDocument();
    const deferred: { resolve?: (value: unknown) => void } = {};
    const connectPromise = new Promise<unknown>((resolve) => { deferred.resolve = resolve; });
    const source = new FakeTrack();
    const clone = new FakeTrack();
    const room = fakeOpenTok(connectPromise);
    const harness = callbacks();
    const adapter = new VonageOriginals(harness.callbacks, {
      loadOpenTok: async () => room.ot,
      cloneAudioTrack: () => clone as unknown as MediaStreamTrack
    });

    const startPromise = adapter.start(credentials, microphoneWith(source));
    await Promise.resolve();
    await Promise.resolve();
    expect(room.session.connect.promise).toHaveBeenCalled();

    await adapter.stop();
    deferred.resolve?.(undefined);
    await startPromise;

    expect(room.session.publish.promise).not.toHaveBeenCalled();
    expect(harness.errors).not.toContain('vonage-connect-failed');
    expect(clone.stopCalls).toBeGreaterThan(0);
    expect(source.stopCalls).toBe(0);
  });
  it('a recreated adapter publishes a fresh clone from the replacement stream without stopping either source', async () => {
    stubDocument();
    const firstSource = new FakeTrack();
    const replacementSource = new FakeTrack();
    const firstClone = new FakeTrack();
    const replacementClone = new FakeTrack();
    const firstRoom = fakeOpenTok();
    const replacementRoom = fakeOpenTok();
    const clones = [firstClone, replacementClone];
    const rooms = [firstRoom, replacementRoom];
    const harness = callbacks();
    const adapter = new VonageOriginals(harness.callbacks, {
      loadOpenTok: vi.fn(() => Promise.resolve(rooms.shift()?.ot)),
      cloneAudioTrack: vi.fn(() => clones.shift() as unknown as MediaStreamTrack)
    });

    await adapter.start(credentials, microphoneWith(firstSource));
    await adapter.stop();
    await adapter.start(credentials, microphoneWith(replacementSource));

    expect(firstRoom.publisher.destroyCalls).toBe(1);
    expect(firstClone.stopCalls).toBeGreaterThan(0);
    expect(replacementRoom.publisher.audioSource).toBe(replacementClone);
    expect(firstSource.stopCalls).toBe(0);
    expect(replacementSource.stopCalls).toBe(0);
    await adapter.stop();
  });

});
