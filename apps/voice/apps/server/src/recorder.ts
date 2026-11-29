import { mkdir, open, type FileHandle } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { ProviderCallbacks, VoiceConnection } from '@arbio-station/voice-protocol';
import { isSafeId, type ProviderPort, type RuntimeSink } from '@arbio-station/core';

/**
 * Local diagnostic session recording (opt-in via RECORD_SESSIONS=true). Taps the provider port of
 * one session: the exact guest PCM forwarded to the voice model, the exact PCM Gemini Live returns
 * for the guest, and observable transcript events. Everything streams to files under
 * `${DATA_DIR}/recordings/`; recording failures are swallowed and never reach the call path.
 */

const WAV_HEADER_BYTES = 44;
const MAX_WAV_DATA_BYTES = 0xffff_ffff - (WAV_HEADER_BYTES - 8);
const DEFAULT_PATCH_INTERVAL_MS = 2_000;
const DEFAULT_MAX_PENDING_BYTES = 4 * 1024 * 1024;
export const GUEST_MIC_SAMPLE_RATE = 16_000;
export const ARBIO_STATION_OUT_SAMPLE_RATE = 24_000;

/** Canonical 44-byte PCM16 mono WAV header for `dataBytes` of sample data. */
export function wavHeader(sampleRate: number, dataBytes: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes + (dataBytes % 2), 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

/**
 * Serialised positional writes to one new file. Memory is bounded by `maxPendingBytes` of queued,
 * not-yet-written data; beyond that, appends are dropped (and counted) rather than buffered.
 */
class QueuedFile {
  private chain: Promise<void>;
  private handle: FileHandle | null = null;
  private offset = 0;
  private pending = 0;
  private failed = false;
  private closed = false;
  dropped = 0;

  constructor(path: string, ready: Promise<void>, private readonly maxPendingBytes: number, private readonly onFailure: () => void) {
    this.chain = ready.then(async () => { this.handle = await open(path, 'wx'); }).catch(() => this.fail());
  }

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.onFailure();
  }

  private run(task: (handle: FileHandle) => Promise<unknown>, bytes = 0): void {
    this.pending += bytes;
    this.chain = this.chain.then(async () => {
      if (this.failed || !this.handle) return;
      try { await task(this.handle); } catch { this.fail(); }
    }).finally(() => { this.pending -= bytes; });
  }

  get writable(): boolean { return !this.failed && !this.closed; }

  append(data: Uint8Array): boolean {
    if (!this.writable) return false;
    if (this.pending + data.byteLength > this.maxPendingBytes) { this.dropped += 1; return false; }
    // Copy: the caller (provider/runtime) may reuse its buffer after this returns.
    const copy = Buffer.from(data);
    const position = this.offset;
    this.offset += copy.byteLength;
    this.run(handle => handle.write(copy, 0, copy.byteLength, position), copy.byteLength);
    return true;
  }

  writeAt(position: number, data: Buffer): void {
    if (this.writable) this.run(handle => handle.write(data, 0, data.byteLength, position));
  }

  async close(): Promise<void> {
    if (this.closed) return this.chain;
    this.closed = true;
    this.chain = this.chain.then(async () => {
      const handle = this.handle;
      this.handle = null;
      await handle?.close().catch(() => this.fail());
    });
    return this.chain;
  }
}

export interface FileOptions { maxPendingBytes?: number; onFailure?: () => void; ready?: Promise<void> }

/**
 * Streaming PCM16 mono WAV writer. The header is written first with zero sizes and re-patched by
 * `patch()` (periodically) and `close()`, so the file is a valid WAV at every point in time;
 * after a crash at most the last unpatched interval is beyond the declared data size.
 */
export class WavWriter {
  private readonly file: QueuedFile;
  private dataBytes = 0;
  private patchedBytes = 0;

  constructor(path: string, readonly sampleRate: number, options: FileOptions = {}) {
    this.file = new QueuedFile(path, options.ready ?? Promise.resolve(), options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES, options.onFailure ?? (() => undefined));
    this.file.append(wavHeader(sampleRate, 0));
  }

  get bytes(): number { return this.dataBytes; }
  get dropped(): number { return this.file.dropped; }

  write(pcm: Uint8Array): boolean {
    if (pcm.byteLength === 0 || this.dataBytes + pcm.byteLength > MAX_WAV_DATA_BYTES) return false;
    if (!this.file.append(pcm)) return false;
    this.dataBytes += pcm.byteLength;
    return true;
  }

  /** Queued after every accepted write, so the declared size never exceeds the bytes on disk. */
  patch(): void {
    if (this.patchedBytes === this.dataBytes) return;
    this.patchedBytes = this.dataBytes;
    const header = wavHeader(this.sampleRate, this.dataBytes);
    this.file.writeAt(4, header.subarray(4, 8));
    this.file.writeAt(40, header.subarray(40, 44));
  }

  async close(): Promise<void> {
    // RIFF chunks are word aligned: an odd data chunk gets one pad byte (not counted in its size).
    if (this.dataBytes % 2 === 1 && this.file.writable) this.file.append(new Uint8Array(1));
    this.patch();
    await this.file.close();
  }
}

export class JsonlWriter {
  private readonly file: QueuedFile;
  constructor(path: string, options: FileOptions = {}) {
    this.file = new QueuedFile(path, options.ready ?? Promise.resolve(), options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES, options.onFailure ?? (() => undefined));
  }
  write(entry: Record<string, unknown>): void { this.file.append(Buffer.from(`${JSON.stringify(entry)}\n`, 'utf8')); }
  close(): Promise<void> { return this.file.close(); }
}

type Entry = Record<string, unknown>;

/** Files of one recorded session. All methods are no-ops after `close()`. */
export class SessionRecording {
  private readonly guestMic: WavWriter;
  private readonly arbioStationOut: WavWriter;
  private readonly timelineFile: JsonlWriter;
  private readonly eventsFile: JsonlWriter;
  private readonly startedAt: number;
  private closing: Promise<void> | null = null;
  private rateWarned = false;

  constructor(readonly dir: string, private readonly now: () => number, private readonly warn: (message: string) => void, maxPendingBytes: number) {
    this.startedAt = now();
    let failed = false;
    const options: FileOptions = {
      maxPendingBytes,
      ready: mkdir(dir, { recursive: true }).then(() => undefined),
      onFailure: () => { if (!failed) { failed = true; warn('Session recording write failed; recording stopped for affected file.'); } }
    };
    this.guestMic = new WavWriter(join(dir, 'guest-mic.wav'), GUEST_MIC_SAMPLE_RATE, options);
    this.arbioStationOut = new WavWriter(join(dir, 'arbio-station-out.wav'), ARBIO_STATION_OUT_SAMPLE_RATE, options);
    this.timelineFile = new JsonlWriter(join(dir, 'arbio-station-out-timeline.jsonl'), options);
    this.eventsFile = new JsonlWriter(join(dir, 'events.jsonl'), options);
  }

  get isClosed(): boolean { return this.closing !== null; }
  private t(): number { return Math.max(0, Math.round(this.now() - this.startedAt)); }

  private rateOk(sampleRate: number, expected: number): boolean {
    if (sampleRate === expected) return true;
    if (!this.rateWarned) { this.rateWarned = true; this.warn(`Session recording skipped audio at ${sampleRate} Hz (expected ${expected} Hz).`); }
    return false;
  }

  guestAudio(pcm: Uint8Array, sampleRate: number): void {
    if (this.isClosed || !this.rateOk(sampleRate, GUEST_MIC_SAMPLE_RATE)) return;
    this.guestMic.write(pcm);
  }

  arbioStationAudio(pcm: Uint8Array, sampleRate: number, itemId: string | undefined, modeEpoch: number): void {
    if (this.isClosed || !this.rateOk(sampleRate, ARBIO_STATION_OUT_SAMPLE_RATE)) return;
    const written = this.arbioStationOut.write(pcm);
    this.timelineFile.write({ type: 'audio', tMs: this.t(), bytes: pcm.byteLength, itemId: itemId ?? null, modeEpoch, ...(written ? {} : { dropped: true }) });
  }

  timeline(type: string, detail: Entry = {}): void {
    if (!this.isClosed) this.timelineFile.write({ type, tMs: this.t(), ...detail });
  }

  event(type: string, detail: Entry = {}): void {
    if (!this.isClosed) this.eventsFile.write({ type, tMs: this.t(), ...detail });
  }

  patch(): void {
    if (this.isClosed) return;
    this.guestMic.patch();
    this.arbioStationOut.patch();
  }

  close(reason: string): Promise<void> {
    if (this.closing) return this.closing;
    const summary = {
      type: 'recording_closed', tMs: this.t(), reason,
      guestMicBytes: this.guestMic.bytes, arbioStationOutBytes: this.arbioStationOut.bytes,
      droppedWrites: this.guestMic.dropped + this.arbioStationOut.dropped
    };
    this.timelineFile.write(summary);
    this.closing = Promise.allSettled([this.guestMic.close(), this.arbioStationOut.close(), this.timelineFile.close(), this.eventsFile.close()]).then(() => undefined);
    return this.closing;
  }
}

export interface RecorderOptions {
  dataDir: string;
  /** One line per session start (folder path only; never content or keys). */
  log?: (message: string) => void;
  warn?: (message: string) => void;
  now?: () => number;
  patchIntervalMs?: number;
  maxPendingBytes?: number;
  /** Storage code guard for transcript text written to disk (codes and Wi-Fi password withheld). */
  redact?: (sessionId: string, text: string) => string;
}

/** Structural view of the controller the recorder observes (ends and stop events). */
export interface RecordedSessions {
  subscribe(sink: RuntimeSink): () => void;
  isActive(sessionId: string): boolean;
}

/** Runs a recording side effect; nothing it throws may reach the provider or runtime. */
function guard(warn: (message: string) => void, task: () => void): void {
  try { task(); } catch { warn('Session recording hook failed.'); }
}

export class SessionRecorder {
  readonly root: string;
  private readonly sessions = new Map<string, SessionRecording>();
  private readonly closing = new Set<Promise<void>>();
  private readonly log: (message: string) => void;
  private readonly warn: (message: string) => void;
  private readonly now: () => number;
  private readonly redact: (sessionId: string, text: string) => string;
  private readonly maxPendingBytes: number;
  private readonly timer: NodeJS.Timeout;
  private unsubscribe: (() => void) | null = null;
  private source: RecordedSessions | null = null;
  private closed = false;

  constructor(options: RecorderOptions) {
    this.root = resolve(options.dataDir, 'recordings');
    this.log = options.log ?? (() => undefined);
    this.warn = options.warn ?? (() => undefined);
    this.now = options.now ?? Date.now;
    this.redact = options.redact ?? ((_sessionId, text) => text);
    this.maxPendingBytes = options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES;
    this.timer = setInterval(() => { for (const recording of this.sessions.values()) guard(this.warn, () => recording.patch()); }, options.patchIntervalMs ?? DEFAULT_PATCH_INTERVAL_MS);
    this.timer.unref();
  }

  /** Observes session ends (to finalize files) and stop events (for the timeline). */
  attach(source: RecordedSessions): void {
    this.unsubscribe?.();
    this.source = source;
    this.unsubscribe = source.subscribe({
      snapshotChanged: id => guard(this.warn, () => { if (this.sessions.has(id) && !source.isActive(id)) void this.end(id, 'session_ended'); }),
      guidance: () => undefined,
      audio: () => undefined,
      stopped: (id, modeEpoch, recipients) => guard(this.warn, () => {
        if (!recipients || recipients.includes('guest')) this.sessions.get(id)?.timeline('stop', { modeEpoch, recipients: recipients ?? 'all' });
      })
    });
  }

  /** The recording folder of an open session (diagnostics/tests). */
  dirFor(sessionId: string): string | undefined { return this.sessions.get(sessionId)?.dir; }

  private open(sessionId: string): SessionRecording | null {
    if (this.closed || !isSafeId(sessionId) || this.source?.isActive(sessionId) === false) return null;
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-');
    const dir = resolve(this.root, `${sessionId}-${stamp}`);
    if (!dir.startsWith(this.root + sep)) return null;
    void this.end(sessionId, 'replaced');
    const recording = new SessionRecording(dir, this.now, this.warn, this.maxPendingBytes);
    this.sessions.set(sessionId, recording);
    this.log(`recording session ${sessionId} to ${dir}`);
    return recording;
  }

  private end(sessionId: string, reason: string): Promise<void> {
    const recording = this.sessions.get(sessionId);
    if (!recording) return Promise.resolve();
    this.sessions.delete(sessionId);
    return this.track(recording.close(reason));
  }

  /** Pending finalizations, so `close()` also waits for sessions that ended just before shutdown. */
  private track(closing: Promise<void>): Promise<void> {
    this.closing.add(closing);
    void closing.finally(() => this.closing.delete(closing));
    return closing;
  }

  /**
   * Per-session provider view (ControllerOptions.sessionProviders). The folder is created lazily
   * on the first voice/transcription connection; a closed recording is never reopened by late
   * provider output for the same runtime.
   */
  providersFor(sessionId: string, base: ProviderPort): ProviderPort {
    let recording: SessionRecording | null = null;
    const current = (): SessionRecording | null => {
      if (!recording) guard(this.warn, () => { recording = this.open(sessionId); });
      return recording && !recording.isClosed ? recording : null;
    };
    const port: ProviderPort = {
      capabilities: base.capabilities,
      health: () => base.health(),
      connectVoice: async (language, modeEpoch, callbacks) => {
        const rec = current();
        if (!rec) return base.connectVoice(language, modeEpoch, callbacks);
        guard(this.warn, () => rec.timeline('voice_connect', { modeEpoch, language }));
        const conn = await base.connectVoice(language, modeEpoch, this.tapVoiceCallbacks(rec, callbacks, sessionId));
        return this.tapVoiceConnection(rec, conn, modeEpoch);
      },
      connectTranscription: (options, callbacks) => {
        const rec = current();
        if (!rec) return base.connectTranscription(options, callbacks);
        return base.connectTranscription(options, {
          ...callbacks,
          onTranscript: item => {
            if (item.final) guard(this.warn, () => rec.event('transcript', { source: 'gradium', role: options.role, kind: item.kind, language: item.language, modeEpoch: item.modeEpoch, final: true, text: this.redact(sessionId, item.text) }));
            callbacks.onTranscript(item);
          }
        });
      },
      connectTranslation: (options, callbacks) => base.connectTranslation(options, callbacks),
      supervise: input => base.supervise(input),
      createRoom: () => base.createRoom(),
      createRoomToken: (id, role) => base.createRoomToken(id, role)
    };
    if (base.vonageApplicationId) port.vonageApplicationId = base.vonageApplicationId;
    return port;
  }

  /** Optional callbacks stay absent when absent: their presence configures the provider (tools). */
  private tapVoiceCallbacks(rec: SessionRecording, callbacks: ProviderCallbacks, sessionId: string): ProviderCallbacks {
    const warn = this.warn;
    const tapped: ProviderCallbacks = {
      ...callbacks,
      onAudio: audio => {
        if (audio.recipient === 'guest' && audio.source === 'arbio-station') guard(warn, () => rec.arbioStationAudio(audio.pcm, audio.sampleRate, audio.itemId, audio.modeEpoch));
        callbacks.onAudio(audio);
      },
      onTranscript: item => {
        guard(warn, () => {
          rec.event('transcript', { source: 'gemini', role: item.role, kind: item.kind, language: item.language, modeEpoch: item.modeEpoch, final: item.final, delivery: item.delivery, text: this.redact(sessionId, item.text) });
          // The provider finalises the Arbio Station caption on turnComplete (or output-transcript finished);
          // ProviderCallbacks carries no separate turn-complete signal.
          if (item.role === 'arbio-station' && item.final) rec.timeline('turnComplete', { modeEpoch: item.modeEpoch, delivery: item.delivery, inferredFrom: 'final_output_transcript' });
        });
        callbacks.onTranscript(item);
      },
      onError: error => {
        guard(warn, () => rec.timeline('error', { code: typeof error?.code === 'string' ? error.code.slice(0, 80) : 'unknown' }));
        callbacks.onError(error);
      }
    };
    const { onInterrupted, onContextRequest, onContextCancelled, onToolRequest, onToolCancelled } = callbacks;
    if (onInterrupted) tapped.onInterrupted = () => { guard(warn, () => rec.timeline('interrupted')); onInterrupted(); };
    if (onContextRequest) tapped.onContextRequest = request => { guard(warn, () => rec.timeline('tool_call', { id: request.id, query: request.query })); onContextRequest(request); };
    if (onContextCancelled) tapped.onContextCancelled = ids => { guard(warn, () => rec.timeline('tool_cancelled', { ids })); onContextCancelled(ids); };
    if (onToolRequest) tapped.onToolRequest = request => { guard(warn, () => rec.timeline('tool_call', { id: request.id, name: request.name })); onToolRequest(request); };
    if (onToolCancelled) tapped.onToolCancelled = ids => { guard(warn, () => rec.timeline('tool_cancelled', { ids })); onToolCancelled(ids); };
    return tapped;
  }

  private tapVoiceConnection(rec: SessionRecording, conn: VoiceConnection, modeEpoch: number): VoiceConnection {
    const warn = this.warn;
    const tapped: VoiceConnection = {
      sendAudio: frame => {
        if (frame.role === 'guest') guard(warn, () => rec.guestAudio(frame.pcm, frame.sampleRate));
        conn.sendAudio(frame);
      },
      sendText: text => conn.sendText(text),
      guide: guidance => conn.guide(guidance),
      interrupt: () => conn.interrupt(),
      close: () => {
        guard(warn, () => rec.timeline('voice_close', { modeEpoch }));
        return conn.close();
      }
    };
    if (conn.provideContext) { const provide = conn.provideContext.bind(conn); tapped.provideContext = (id, result) => provide(id, result); }
    if (conn.provideToolResult) { const provideTool = conn.provideToolResult.bind(conn); tapped.provideToolResult = (id, result) => provideTool(id, result); }
    if (conn.restoreContext) { const restore = conn.restoreContext.bind(conn); tapped.restoreContext = items => restore(items); }
    return tapped;
  }

  /** Finalizes every open recording (server shutdown). */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const id of [...this.sessions.keys()]) void this.end(id, 'shutdown');
    await Promise.allSettled([...this.closing]);
  }
}

/** Strict opt-in: only the literal `true` enables recording. */
export const recordingEnabled = (env: NodeJS.ProcessEnv): boolean => env.RECORD_SESSIONS?.trim() === 'true';
