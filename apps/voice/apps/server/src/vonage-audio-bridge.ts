import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import type { OutboundAudio, SessionController } from '@arbio-station/core';
import {
  parsePcmSampleRateFromMimeType,
  resamplePcm16Mono,
} from '@arbio-station/providers';

/**
 * ===============================================================================================
 * High-Efficiency Bidirectional Vonage Audio Connector Bridge (`/api/vonage/audio/:sessionId`)
 * ===============================================================================================
 *
 * Bridges raw binary PCM16 audio directly between a Vonage Video Audio Room (via Vonage Audio
 * Connector `connectToWebsocket`) and `SessionRuntime` (Gradium STT -> Gemini Flash -> Gradium TTS
 * or Gemini Live):
 *
 * - Zero-copy binary PCM16 streaming:
 *     * Inbound: coalesces four 20 ms raw binary Vonage PCM16 frames (960 B @ 24 kHz or 640 B @
 *       16 kHz) into one 80 ms aligned batch (3,840 B @ 24 kHz) matching Gradium ASR's exact native
 *       frame cadence — reducing allocation, JSON/base64, and dispatch overhead by 4x.
 *     * Outbound: slices synthesized 24 kHz Gradium TTS PCM16 (with automatic resampling if Vonage
 *       negotiated 16 kHz) into paced 20 ms raw binary frames (960 B @ 24 kHz / 640 B @ 16 kHz)
 *       with a bounded backpressure ring so Vonage's room jitter buffer never overflows.
 * - Instant barge-in synchronization:
 *     * Whenever `SessionRuntime` emits `stopped` (guest barge-in, Stop button, or AI -> human
 *       handover), the bridge synchronously flushes all queued outbound PCM frames and sends
 *       Vonage's documented `{"event":"websocket:clear"}` control frame.
 * - Defense-in-depth authentication:
 *     * Per-session 256-bit random capability token (`issueBridgeToken`), stored exclusively as a
 *       SHA-256 digest and verified in constant time (`crypto.timingSafeEqual`) via the
 *       `x-vonage-bridge-token` handshake header (query strings are unconditionally rejected).
 */

const BRIDGE_PATH = /^\/api\/vonage\/audio\/([A-Za-z0-9_-]{1,64})$/;
const BRIDGE_TOKEN_HEADER = 'x-vonage-bridge-token';
const MAX_INBOUND_BINARY_BYTES = 64 * 1024;
const MAX_OUTBOUND_QUEUE_FRAMES = 250; // 250 * 20 ms = 5 seconds bounded outbound audio ceiling
const MAX_WS_BUFFERED_BYTES = 256 * 1024;
const OUTBOUND_FRAME_DURATION_MS = 20;
const INBOUND_COALESCE_FRAMES = 4; // 4 * 20 ms = 80 ms (3,840 B @ 24 kHz = Gradium native frame)

type NegotiatedRate = 16000 | 24000;

export interface VonageAudioBridgeOptions {
  controller: SessionController;
  /** Public wss:// base URI (e.g. wss://voice.arbio.example) used when initiating Vonage connectToWebsocket. */
  publicWsBaseUrl?: string;
  /** Initiates the Vonage Video Audio Connector call for a Vonage room session. */
  connectRoomStream?: (input: {
    vonageSessionId: string;
    wsUri: string;
    audioRate: 16000 | 24000;
    headers: Record<string, string>;
  }) => Promise<{ id: string; connectionId: string }>;
  /** Disconnects a previously started Vonage Video Audio Connector call. */
  disconnectRoomStream?: (callId: string) => Promise<void>;
  /** Frame pacing interval in ms (defaults to 20 ms matching Vonage Audio Connector's 20 ms cadence). */
  frameIntervalMs?: number;
  warn?: (message: string) => void;
}

interface BridgeConnection {
  readonly sessionId: string;
  readonly ws: WebSocket;
  rate: NegotiatedRate;
  inboundSequence: number;
  inboundChunks: Buffer[];
  inboundBytes: number;
  outboundFrames: Uint8Array[];
  outboundTail: Uint8Array | null;
  pacer: ReturnType<typeof setInterval> | null;
  closed: boolean;
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function frameBytesFor(rate: NegotiatedRate, ms: number): number {
  return Math.round((rate * ms) / 1000) * 2;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * Authenticated WebSocket server handling bidirectional binary PCM16 streams from Vonage Video
 * Audio Connector for voice sessions whose `transport === 'vonage'`.
 */
export class VonageAudioBridge {
  private readonly wss: WebSocketServer;
  private readonly tokens = new Map<string, Buffer>();
  private readonly connections = new Map<string, BridgeConnection>();
  private readonly connectorCallIds = new Map<string, string>();
  private readonly unsubscribe: () => void;
  private readonly frameIntervalMs: number;
  private readonly warn: (message: string) => void;

  /** Diagnostic metrics (contain zero speech content or secrets). */
  readonly stats = {
    inboundBinaryFrames: 0,
    inboundBatchesForwarded: 0,
    outboundBinaryFrames: 0,
    outboundFramesDropped: 0,
    clearEventsSent: 0,
  };

  constructor(private readonly options: VonageAudioBridgeOptions) {
    this.frameIntervalMs = Math.max(5, options.frameIntervalMs ?? OUTBOUND_FRAME_DURATION_MS);
    this.warn = options.warn ?? (() => undefined);
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_INBOUND_BINARY_BYTES,
      perMessageDeflate: false,
    });

    this.unsubscribe = options.controller.subscribe({
      snapshotChanged: (sessionId) => {
        if (!options.controller.isActive(sessionId)) {
          this.disconnectSession(sessionId);
          return;
        }
        const record = options.controller.store.get(sessionId);
        // On handover out of AI mode (direct / translated), clear any residual AI TTS buffer in the Vonage room.
        if (record && record.mode !== 'ai') {
          this.clearOutbound(sessionId);
        }
      },
      guidance: () => undefined,
      audio: (sessionId, audio) => this.enqueueOutboundAudio(sessionId, audio),
      stopped: (sessionId, _modeEpoch, recipients) => {
        if (!recipients || recipients.includes('guest')) {
          this.clearOutbound(sessionId);
        }
      },
    });
  }

  /** Issues a one-session 256-bit bridge token; only its SHA-256 hash is retained server-side. */
  issueBridgeToken(sessionId: string): string {
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(sessionId, sha256Digest(token));
    return token;
  }

  revokeBridgeToken(sessionId: string): void {
    this.tokens.delete(sessionId);
  }

  matchesPath(url: string | undefined): boolean {
    if (!url || url.includes('?')) return false;
    return BRIDGE_PATH.test(url);
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = req.url ?? '';
    if (url.includes('?')) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    const match = BRIDGE_PATH.exec(url);
    const sessionId = match?.[1];
    if (!sessionId) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    if (!this.options.controller.isActive(sessionId)) {
      rejectUpgrade(socket, 410, 'Gone');
      return;
    }

    const expectedHash = this.tokens.get(sessionId);
    const rawHeader = req.headers[BRIDGE_TOKEN_HEADER];
    const presented = typeof rawHeader === 'string' ? rawHeader.trim() : '';
    if (!expectedHash || !presented || presented.length > 512) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }
    const actualHash = sha256Digest(presented);
    if (!timingSafeEqual(actualHash, expectedHash)) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(sessionId, ws));
  }

  private attach(sessionId: string, ws: WebSocket): void {
    const existing = this.connections.get(sessionId);
    if (existing) {
      this.closeConnection(existing, 4409, 'replaced by newer connector');
    }

    const conn: BridgeConnection = {
      sessionId,
      ws,
      rate: 24000,
      inboundSequence: 0,
      inboundChunks: [],
      inboundBytes: 0,
      outboundFrames: [],
      outboundTail: null,
      pacer: null,
      closed: false,
    };
    this.connections.set(sessionId, conn);

    ws.on('message', (data, isBinary) => {
      if (conn.closed) return;
      if (!isBinary) {
        this.handleControlMessage(conn, data);
        return;
      }
      this.handleInboundBinaryPcm(conn, data);
    });

    ws.on('close', () => this.cleanupConnection(conn));
    ws.on('error', () => this.closeConnection(conn, 1011, 'bridge socket error'));
  }

  private handleControlMessage(conn: BridgeConnection, data: RawData): void {
    try {
      const parsed = JSON.parse(rawDataToBuffer(data).toString('utf8')) as {
        event?: string;
        'content-type'?: string;
      };
      if (parsed.event === 'websocket:connected') {
        const negotiated = parsePcmSampleRateFromMimeType(parsed['content-type'], 24000);
        conn.rate = negotiated === 16000 ? 16000 : 24000;
      }
    } catch {
      this.warn('Ignored malformed Vonage Audio Connector control message.');
    }
  }

  private handleInboundBinaryPcm(conn: BridgeConnection, data: RawData): void {
    const buf = rawDataToBuffer(data);
    if (buf.byteLength === 0 || buf.byteLength % 2 !== 0 || buf.byteLength > MAX_INBOUND_BINARY_BYTES) {
      return;
    }
    this.stats.inboundBinaryFrames += 1;

    conn.inboundChunks.push(buf);
    conn.inboundBytes += buf.byteLength;

    const targetBatchBytes = frameBytesFor(conn.rate, OUTBOUND_FRAME_DURATION_MS * INBOUND_COALESCE_FRAMES);
    if (conn.inboundBytes < targetBatchBytes) {
      return;
    }

    this.flushInboundBatch(conn);
  }

  private flushInboundBatch(conn: BridgeConnection): void {
    if (conn.inboundBytes === 0 || conn.inboundChunks.length === 0) return;
    const merged =
      conn.inboundChunks.length === 1
        ? conn.inboundChunks[0]!
        : Buffer.concat(conn.inboundChunks, conn.inboundBytes);
    conn.inboundChunks = [];
    conn.inboundBytes = 0;

    const record = this.options.controller.store.get(conn.sessionId);
    if (!record || record.status !== 'active' || record.mode !== 'ai') return;

    conn.inboundSequence += 1;
    try {
      const rejection = this.options.controller.runtime(conn.sessionId).handleAudio('guest', {
        pcm: merged.toString('base64'),
        sampleRate: conn.rate,
        sequence: conn.inboundSequence,
        modeEpoch: record.modeEpoch,
      });
      if (rejection === null) {
        this.stats.inboundBatchesForwarded += 1;
      }
    } catch {
      this.warn('Failed to forward Vonage Audio Connector batch to SessionRuntime.');
    }
  }

  private enqueueOutboundAudio(sessionId: string, audio: OutboundAudio): void {
    const conn = this.connections.get(sessionId);
    if (!conn || conn.closed || conn.ws.readyState !== conn.ws.OPEN) return;
    if (audio.recipient !== 'guest' || audio.source !== 'arbio-station') return;

    const pcmAtRate =
      audio.sampleRate === conn.rate
        ? audio.pcm
        : resamplePcm16Mono(audio.pcm, audio.sampleRate, conn.rate);

    const frameBytes = frameBytesFor(conn.rate, OUTBOUND_FRAME_DURATION_MS);

    // Stitch any odd remainder from the previous chunk so every binary frame sent to Vonage is
    // strictly 20 ms aligned (960 bytes @ 24 kHz or 640 bytes @ 16 kHz).
    let combined: Uint8Array;
    if (conn.outboundTail && conn.outboundTail.byteLength > 0) {
      combined = new Uint8Array(conn.outboundTail.byteLength + pcmAtRate.byteLength);
      combined.set(conn.outboundTail, 0);
      combined.set(pcmAtRate, conn.outboundTail.byteLength);
      conn.outboundTail = null;
    } else {
      combined = pcmAtRate;
    }

    let offset = 0;
    while (offset + frameBytes <= combined.byteLength) {
      const frame = combined.subarray(offset, offset + frameBytes);
      if (conn.outboundFrames.length >= MAX_OUTBOUND_QUEUE_FRAMES) {
        conn.outboundFrames.shift();
        this.stats.outboundFramesDropped += 1;
      }
      conn.outboundFrames.push(frame);
      offset += frameBytes;
    }

    if (offset < combined.byteLength) {
      conn.outboundTail = combined.slice(offset);
    }

    this.ensureOutboundPacer(conn);
  }

  private ensureOutboundPacer(conn: BridgeConnection): void {
    if (conn.pacer !== null || conn.closed) return;
    // Emit the first frame immediately for minimum latency, then pace remaining frames at 20 ms.
    this.pumpOneOutboundFrame(conn);
    if (conn.outboundFrames.length === 0 || conn.closed) return;
    conn.pacer = setInterval(() => {
      this.pumpOneOutboundFrame(conn);
    }, this.frameIntervalMs);
    conn.pacer.unref?.();
  }

  private pumpOneOutboundFrame(conn: BridgeConnection): void {
    if (conn.closed || conn.ws.readyState !== conn.ws.OPEN) {
      this.stopOutboundPacer(conn);
      return;
    }
    if (conn.ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
      return;
    }
    const next = conn.outboundFrames.shift();
    if (!next) {
      this.stopOutboundPacer(conn);
      return;
    }
    try {
      conn.ws.send(next, { binary: true });
      this.stats.outboundBinaryFrames += 1;
    } catch {
      this.closeConnection(conn, 1011, 'outbound audio send failed');
    }
  }

  private stopOutboundPacer(conn: BridgeConnection): void {
    if (conn.pacer !== null) {
      clearInterval(conn.pacer);
      conn.pacer = null;
    }
  }

  /** Flushes queued outbound frames and sends Vonage's `websocket:clear` barge-in control frame. */
  clearOutbound(sessionId: string): void {
    const conn = this.connections.get(sessionId);
    if (!conn || conn.closed) return;
    conn.outboundFrames.length = 0;
    conn.outboundTail = null;
    this.stopOutboundPacer(conn);
    if (conn.ws.readyState === conn.ws.OPEN) {
      try {
        conn.ws.send(JSON.stringify({ event: 'websocket:clear' }));
        this.stats.clearEventsSent += 1;
      } catch {
        this.closeConnection(conn, 1011, 'clear send failed');
      }
    }
  }

  /**
   * Issues a per-session 256-bit bridge token and asks Vonage Video Audio Connector to open a
   * bidirectional 24 kHz PCM16 WebSocket into `/api/vonage/audio/:sessionId`.
   */
  async connectRoom(sessionId: string, vonageSessionId: string): Promise<{ id: string; connectionId: string } | null> {
    if (!this.options.connectRoomStream || !this.options.publicWsBaseUrl) return null;
    const token = this.issueBridgeToken(sessionId);
    const base = this.options.publicWsBaseUrl.replace(/\/+$/, '');
    const wsUri = `${base}/api/vonage/audio/${encodeURIComponent(sessionId)}`;
    try {
      const connected = await this.options.connectRoomStream({
        vonageSessionId,
        wsUri,
        audioRate: 24000,
        headers: { [BRIDGE_TOKEN_HEADER]: token },
      });
      this.connectorCallIds.set(sessionId, connected.id);
      return connected;
    } catch {
      this.revokeBridgeToken(sessionId);
      this.warn(`Vonage Audio Connector could not attach to session ${sessionId}; browser WS transport remains active.`);
      return null;
    }
  }

  disconnectSession(sessionId: string): void {
    this.tokens.delete(sessionId);
    const callId = this.connectorCallIds.get(sessionId);
    if (callId) {
      this.connectorCallIds.delete(sessionId);
      void this.options.disconnectRoomStream?.(callId).catch(() => undefined);
    }
    const conn = this.connections.get(sessionId);
    if (conn) {
      this.closeConnection(conn, 1000, 'session ended');
    }
  }

  private closeConnection(conn: BridgeConnection, code: number, reason: string): void {
    if (conn.closed) return;
    this.cleanupConnection(conn);
    try {
      conn.ws.close(code, reason);
    } catch {
      conn.ws.terminate();
    }
  }

  private cleanupConnection(conn: BridgeConnection): void {
    if (conn.closed) return;
    conn.closed = true;
    this.stopOutboundPacer(conn);
    conn.outboundFrames.length = 0;
    conn.outboundTail = null;
    conn.inboundChunks.length = 0;
    conn.inboundBytes = 0;
    if (this.connections.get(conn.sessionId) === conn) {
      this.connections.delete(conn.sessionId);
    }
  }

  activeSessionCount(): number {
    return this.connections.size;
  }

  shutdown(): void {
    this.unsubscribe();
    this.tokens.clear();
    for (const callId of this.connectorCallIds.values()) {
      void this.options.disconnectRoomStream?.(callId).catch(() => undefined);
    }
    this.connectorCallIds.clear();
    for (const conn of [...this.connections.values()]) {
      this.closeConnection(conn, 1001, 'server shutdown');
    }
    this.connections.clear();
    this.wss.close();
  }
}
