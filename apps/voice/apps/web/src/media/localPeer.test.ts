import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalOriginalPeer, parsePeerSignal } from './localPeer';

describe('local WebRTC signal validation', () => {
  it('accepts serialisable SDP, ICE and bye signals', () => {
    expect(parsePeerSignal({ kind: 'description', description: { type: 'offer', sdp: 'dummy-sdp' } })?.kind).toBe('description');
    expect(parsePeerSignal({ kind: 'candidate', candidate: { candidate: 'candidate:dummy', sdpMid: '0', sdpMLineIndex: 0 } })?.kind).toBe('candidate');
    expect(parsePeerSignal({ kind: 'bye' })?.kind).toBe('bye');
  });

  it('rejects malformed or arbitrary signal payloads', () => {
    expect(parsePeerSignal(null)).toBeNull();
    expect(parsePeerSignal({ kind: 'execute', command: 'not-a-signal' })).toBeNull();
    expect(parsePeerSignal({ kind: 'description', description: { type: 'offer', sdp: 42 } })).toBeNull();
  });
});


class FakePeerTrack {
  readyState: 'live' | 'ended' = 'live';
  constructor(readonly id: string) {}
}

class FakePeerSender {
  constructor(readonly track: FakePeerTrack) {}
}

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  readonly senders: FakePeerSender[] = [];
  readonly removed: string[] = [];
  onnegotiationneeded: (() => void) | null = null;
  onicecandidate: unknown = null;
  ontrack: unknown = null;
  oniceconnectionstatechange: unknown = null;
  onconnectionstatechange: unknown = null;
  constructor() { FakePeerConnection.instances.push(this); }
  addTrack(track: FakePeerTrack): FakePeerSender {
    const sender = new FakePeerSender(track);
    this.senders.push(sender);
    return sender;
  }
  removeTrack(sender: FakePeerSender): void {
    this.removed.push(sender.track.id);
    const index = this.senders.indexOf(sender);
    if (index >= 0) this.senders.splice(index, 1);
  }
  getSenders(): FakePeerSender[] { return this.senders; }
  close(): void {}
}

function fakeStream(track: FakePeerTrack): MediaStream {
  return { getAudioTracks: () => [track as unknown as MediaStreamTrack] } as MediaStream;
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakePeerConnection.instances = [];
});

describe('local peer microphone replacement', () => {
  it('removes an ended superseded sender instead of accumulating dead audio tracks', () => {
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    const peer = new LocalOriginalPeer('guest', {
      sendSignal: () => undefined,
      onRemoteStream: () => undefined,
      onState: () => undefined,
      onError: () => undefined
    });
    const oldTrack = new FakePeerTrack('old-mic');
    const replacementTrack = new FakePeerTrack('replacement-mic');

    peer.start(fakeStream(oldTrack));
    expect(FakePeerConnection.instances[0]?.senders.map((sender) => sender.track.id)).toEqual(['old-mic']);

    oldTrack.readyState = 'ended';
    peer.start(fakeStream(replacementTrack));

    const connection = FakePeerConnection.instances[0];
    expect(connection?.removed).toEqual(['old-mic']);
    expect(connection?.senders.map((sender) => sender.track.id)).toEqual(['replacement-mic']);

    peer.start(fakeStream(replacementTrack));
    expect(connection?.senders).toHaveLength(1);
  });
});
