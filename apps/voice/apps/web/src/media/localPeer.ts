import { z } from 'zod';
import type { PeerState } from '../lib/sessionReducer';

const rtcDescriptionSchema = z.object({
  type: z.enum(['offer', 'answer', 'pranswer', 'rollback']),
  sdp: z.string().optional()
});

const rtcCandidateSchema = z.object({
  candidate: z.string().optional(),
  sdpMid: z.string().nullable().optional(),
  sdpMLineIndex: z.number().nullable().optional(),
  usernameFragment: z.string().nullable().optional()
});

export const peerSignalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('description'), description: rtcDescriptionSchema }).strict(),
  z.object({ kind: z.literal('candidate'), candidate: rtcCandidateSchema }).strict(),
  z.object({ kind: z.literal('bye') }).strict()
]);

export type PeerSignal = z.infer<typeof peerSignalSchema>;

export function parsePeerSignal(value: unknown): PeerSignal | null {
  const result = peerSignalSchema.safeParse(value);
  return result.success ? result.data : null;
}

export interface LocalOriginalPeerCallbacks {
  sendSignal: (signal: PeerSignal) => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onState: (state: PeerState) => void;
  onError: (error: { code: string; message: string }) => void;
}

/**
 * Perfect-negotiation WebRTC controller for guest/human original audio. It uses
 * only application-server signal relay messages; no operator/private channel is involved.
 */
export class LocalOriginalPeer {
  private peer: RTCPeerConnection | null = null;
  private makingOffer = false;
  private ignoreOffer = false;
  private readonly polite: boolean;
  private closed = true;

  constructor(
    private readonly role: 'guest' | 'human',
    private readonly callbacks: LocalOriginalPeerCallbacks
  ) {
    // Exactly one side is polite. This resolves simultaneous offers without an extra handshake.
    this.polite = role === 'guest';
  }

  start(stream: MediaStream): void {
    if (this.peer) {
      this.publishStream(stream);
      return;
    }
    this.closed = false;
    const peer = new RTCPeerConnection({ iceServers: [] });
    this.peer = peer;
    this.callbacks.onState('connecting');
    this.publishStream(stream);

    peer.onnegotiationneeded = () => {
      void (async () => {
        try {
          this.makingOffer = true;
          await peer.setLocalDescription();
          const local = peer.localDescription;
          if (local) {
            this.callbacks.sendSignal({
              kind: 'description',
              description: { type: local.type, ...(local.sdp ? { sdp: local.sdp } : {}) }
            });
          }
        } catch {
          this.callbacks.onError({ code: 'webrtc-negotiation', message: 'Original-audio negotiation failed.' });
          this.callbacks.onState('failed');
        } finally {
          this.makingOffer = false;
        }
      })();
    };

    peer.onicecandidate = (event) => {
      if (!event.candidate) return;
      const candidate = event.candidate.toJSON();
      this.callbacks.sendSignal({ kind: 'candidate', candidate });
    };

    peer.ontrack = (event) => {
      const streamFromEvent = event.streams[0] ?? new MediaStream([event.track]);
      this.callbacks.onRemoteStream(streamFromEvent);
    };

    peer.oniceconnectionstatechange = () => {
      if (this.peer !== peer) return;
      if (peer.iceConnectionState === 'connected' || peer.iceConnectionState === 'completed') this.callbacks.onState('connected');
      else if (peer.iceConnectionState === 'failed') this.callbacks.onState('failed');
      else if (peer.iceConnectionState === 'disconnected') this.callbacks.onState('degraded');
      else if (peer.iceConnectionState === 'closed') this.callbacks.onState('closed');
    };

    peer.onconnectionstatechange = () => {
      if (this.peer !== peer) return;
      if (peer.connectionState === 'failed') {
        this.callbacks.onError({ code: 'webrtc-failed', message: 'Original-audio peer connection failed.' });
        this.callbacks.onState('failed');
      }
    };
  }

  async handleSignal(value: unknown): Promise<void> {
    const signal = parsePeerSignal(value);
    if (!signal) {
      this.callbacks.onError({ code: 'webrtc-invalid-signal', message: 'An invalid original-audio signal was ignored.' });
      return;
    }
    if (signal.kind === 'bye') {
      this.closePeerOnly();
      this.callbacks.onRemoteStream(null);
      this.callbacks.onState('closed');
      return;
    }

    const peer = this.peer;
    if (!peer || this.closed) return;

    try {
      if (signal.kind === 'description') {
        const description = signal.description;
        const offerCollision = description.type === 'offer' && (this.makingOffer || peer.signalingState !== 'stable');
        this.ignoreOffer = !this.polite && offerCollision;
        if (this.ignoreOffer) return;

        await peer.setRemoteDescription(description);
        if (description.type === 'offer') {
          await peer.setLocalDescription();
          const local = peer.localDescription;
          if (local) {
            this.callbacks.sendSignal({
              kind: 'description',
              description: { type: local.type, ...(local.sdp ? { sdp: local.sdp } : {}) }
            });
          }
        }
        return;
      }

      if (!this.ignoreOffer) {
        await peer.addIceCandidate({
          candidate: signal.candidate.candidate ?? '',
          ...(signal.candidate.sdpMid !== undefined ? { sdpMid: signal.candidate.sdpMid } : {}),
          ...(signal.candidate.sdpMLineIndex !== undefined ? { sdpMLineIndex: signal.candidate.sdpMLineIndex } : {}),
          ...(signal.candidate.usernameFragment !== undefined ? { usernameFragment: signal.candidate.usernameFragment } : {})
        });
      }
    } catch {
      this.callbacks.onError({ code: 'webrtc-signal-failed', message: 'Original-audio signalling could not be applied.' });
      this.callbacks.onState('failed');
    }
  }

  async stop(sendBye = true): Promise<void> {
    if (this.closed && !this.peer) return;
    this.closed = true;
    if (sendBye) this.callbacks.sendSignal({ kind: 'bye' });
    this.closePeerOnly();
    this.callbacks.onRemoteStream(null);
    this.callbacks.onState('closed');
  }

  private publishStream(stream: MediaStream): void {
    const peer = this.peer;
    if (!peer) return;
    const replacementTracks = stream.getAudioTracks().filter((track) => track.readyState === 'live');
    const replacementIds = new Set(replacementTracks.map((track) => track.id));

    // Reacquisition creates a new track identity. Remove ended or superseded senders rather
    // than accumulating dead audio tracks alongside the replacement microphone.
    for (const sender of peer.getSenders()) {
      const track = sender.track;
      if (!track || track.readyState !== 'live' || !replacementIds.has(track.id)) {
        try {
          peer.removeTrack(sender);
        } catch {
          // removeTrack can race renegotiation; add/replace below is still bounded by ID.
        }
      }
    }

    const existingTrackIds = new Set(peer.getSenders().map((sender) => sender.track?.id).filter(Boolean));
    for (const track of replacementTracks) {
      if (!existingTrackIds.has(track.id)) peer.addTrack(track, stream);
    }
  }

  private closePeerOnly(): void {
    const peer = this.peer;
    this.peer = null;
    if (!peer) return;
    peer.onnegotiationneeded = null;
    peer.onicecandidate = null;
    peer.ontrack = null;
    peer.oniceconnectionstatechange = null;
    peer.onconnectionstatechange = null;
    for (const sender of peer.getSenders()) {
      try {
        peer.removeTrack(sender);
      } catch {
        // removeTrack can race renegotiation; close() below is authoritative.
      }
    }
    peer.close();
  }
}
