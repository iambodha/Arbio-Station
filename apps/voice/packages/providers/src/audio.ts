import type { AudioInput } from '@arbio-station/voice-contracts';
import { ProviderError } from './sanitize.js';

export const MAX_PCM_FRAME_BYTES = 96_000;
export const GRADIUM_INPUT_SAMPLE_RATE = 24_000;
export const GRADIUM_OUTPUT_PCM_FORMAT = 'pcm_24000';
export const GRADIUM_OUTPUT_SAMPLE_RATE = 24_000;
export const GRADIUM_80MS_FRAME_BYTES_24K = 3_840; // 1920 16-bit samples = 80ms @ 24kHz

const BASE64_STRICT_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export type FrameValidationResult =
  | { ok: true; sequenceGap: number; cumulativeSamples: number; cumulativeMs: number }
  | {
      ok: false;
      reason:
        | 'stale_epoch'
        | 'role_mismatch'
        | 'participant_mismatch'
        | 'invalid_sample_rate'
        | 'invalid_pcm'
        | 'duplicate_or_late_sequence';
      detail: string;
    };

export function validatePcm16Bytes(
  pcm: Uint8Array,
  maxBytes = MAX_PCM_FRAME_BYTES
): { ok: true } | { ok: false; detail: string } {
  if (!(pcm instanceof Uint8Array)) {
    return { ok: false, detail: 'PCM payload must be a Uint8Array' };
  }
  if (pcm.byteLength === 0) {
    return { ok: false, detail: 'PCM payload must not be empty' };
  }
  if (pcm.byteLength % 2 !== 0) {
    return { ok: false, detail: 'PCM16 payload byte length must be even' };
  }
  if (pcm.byteLength > maxBytes) {
    return {
      ok: false,
      detail: `PCM16 payload byte length ${pcm.byteLength} exceeds limit ${maxBytes}`,
    };
  }
  return { ok: true };
}

export function pcmToBase64(pcm: Uint8Array): string {
  const valid = validatePcm16Bytes(pcm);
  if (!valid.ok) {
    throw new ProviderError('INVALID_PCM_FRAME', valid.detail);
  }
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
}

export function base64ToPcm(
  encoded: string,
  maxBytes = MAX_PCM_FRAME_BYTES * 4
): Uint8Array {
  if (typeof encoded !== 'string') {
    throw new ProviderError('INVALID_AUDIO_BASE64', 'Audio payload must be a base64 string');
  }
  const clean = encoded.replace(/\s+/g, '');
  if (clean.length === 0 || clean.length % 4 !== 0 || !BASE64_STRICT_PATTERN.test(clean)) {
    throw new ProviderError('INVALID_AUDIO_BASE64', 'Malformed base64 audio payload');
  }
  const decoded = Buffer.from(clean, 'base64');
  if (decoded.byteLength === 0 || decoded.byteLength % 2 !== 0) {
    throw new ProviderError(
      'INVALID_AUDIO_BASE64',
      'Decoded PCM16 audio payload must be non-empty and 16-bit aligned'
    );
  }
  if (decoded.byteLength > maxBytes) {
    throw new ProviderError(
      'INVALID_AUDIO_BASE64',
      `Decoded PCM16 audio payload exceeds limit ${maxBytes}`
    );
  }
  return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
}

export function parsePcmSampleRateFromMimeType(
  mimeType: string | undefined,
  fallbackRate = 24_000
): number {
  if (!mimeType) {
    return fallbackRate;
  }
  const match = /(?:^|;|\s)rate=(\d{4,6})\b/i.exec(mimeType);
  if (!match?.[1]) {
    return fallbackRate;
  }
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed < 8_000 || parsed > 96_000) {
    return fallbackRate;
  }
  return parsed;
}

/**
 * Resamples 16-bit signed little-endian mono PCM from `fromRate` to `toRate`
 * using clamped linear interpolation. Returns original view when rates match.
 */
export function resamplePcm16Mono(
  pcm: Uint8Array,
  fromRate: number,
  toRate: number
): Uint8Array {
  const valid = validatePcm16Bytes(pcm, MAX_PCM_FRAME_BYTES * 4);
  if (!valid.ok) {
    throw new ProviderError('INVALID_PCM_FRAME', valid.detail);
  }
  if (fromRate <= 0 || toRate <= 0 || !Number.isFinite(fromRate) || !Number.isFinite(toRate)) {
    throw new ProviderError('INVALID_SAMPLE_RATE', 'Sample rates must be positive numbers');
  }
  if (fromRate === toRate) {
    return pcm;
  }

  const inSamples = pcm.byteLength / 2;
  const outSamples = Math.max(1, Math.round((inSamples * toRate) / fromRate));
  const inView = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const outBytes = new Uint8Array(outSamples * 2);
  const outView = new DataView(outBytes.buffer);

  const ratio = fromRate / toRate;
  for (let i = 0; i < outSamples; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(inSamples - 1, Math.floor(srcPos));
    const idx1 = Math.min(inSamples - 1, idx0 + 1);
    const frac = srcPos - idx0;

    const s0 = inView.getInt16(idx0 * 2, true);
    const s1 = inView.getInt16(idx1 * 2, true);
    const interpolated = Math.round(s0 + (s1 - s0) * frac);
    const clamped = Math.max(-32768, Math.min(32767, interpolated));
    outView.setInt16(i * 2, clamped, true);
  }

  return outBytes;
}

export function chunkPcmBytes(pcm: Uint8Array, chunkBytes: number): Uint8Array[] {
  const alignedChunk = Math.max(2, chunkBytes & ~1);
  if (pcm.byteLength <= alignedChunk) {
    return [pcm];
  }
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < pcm.byteLength; offset += alignedChunk) {
    const end = Math.min(pcm.byteLength, offset + alignedChunk);
    chunks.push(pcm.subarray(offset, end));
  }
  return chunks;
}

export function normalizeOutputSampleRate(
  pcm: Uint8Array,
  sampleRate: number
): { pcm: Uint8Array; sampleRate: 16000 | 24000 | 48000 } {
  if (sampleRate === 16000 || sampleRate === 24000 || sampleRate === 48000) {
    return { pcm, sampleRate };
  }
  return {
    pcm: resamplePcm16Mono(pcm, sampleRate, 24000),
    sampleRate: 24000,
  };
}

export interface AudioStreamTrackerOptions {
  modeEpoch: number;
  allowEpochAdvance?: boolean;
  expectedRole?: 'guest' | 'human';
  expectedParticipantId?: string;
  maxFrameBytes?: number;
}

/**
 * Validates incoming original AudioInput frames for epoch, speaker/participant
 * authority, sample rate, PCM16 alignment, monotonic sequence numbers, and
 * cumulative sample timing.
 */
export class AudioStreamTracker {
  private currentModeEpoch: number;
  private readonly allowEpochAdvance: boolean;
  private readonly expectedRole?: 'guest' | 'human';
  private readonly expectedParticipantId?: string;
  private readonly maxFrameBytes: number;
  private lastSequence: number | null = null;
  private cumulativeSamplesAt24k = 0;

  constructor(options: AudioStreamTrackerOptions) {
    this.currentModeEpoch = options.modeEpoch;
    this.allowEpochAdvance = options.allowEpochAdvance ?? false;
    this.expectedRole = options.expectedRole;
    this.expectedParticipantId = options.expectedParticipantId;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_PCM_FRAME_BYTES;
  }

  get activeEpoch(): number {
    return this.currentModeEpoch;
  }

  accept(frame: AudioInput): FrameValidationResult {
    if (this.allowEpochAdvance) {
      if (frame.modeEpoch < this.currentModeEpoch) {
        return {
          ok: false,
          reason: 'stale_epoch',
          detail: `Frame modeEpoch ${frame.modeEpoch} precedes active modeEpoch ${this.currentModeEpoch}`,
        };
      }
      if (frame.modeEpoch > this.currentModeEpoch) {
        this.currentModeEpoch = frame.modeEpoch;
        this.lastSequence = null;
      }
    } else if (frame.modeEpoch !== this.currentModeEpoch) {
      return {
        ok: false,
        reason: 'stale_epoch',
        detail: `Frame modeEpoch ${frame.modeEpoch} does not match active modeEpoch ${this.currentModeEpoch}`,
      };
    }

    if (this.expectedRole && frame.role !== this.expectedRole) {
      return {
        ok: false,
        reason: 'role_mismatch',
        detail: `Frame role '${frame.role}' does not match expected source role '${this.expectedRole}'`,
      };
    }

    if (this.expectedParticipantId && frame.participantId !== this.expectedParticipantId) {
      return {
        ok: false,
        reason: 'participant_mismatch',
        detail: `Frame participantId '${frame.participantId}' does not match expected '${this.expectedParticipantId}'`,
      };
    }

    if (frame.sampleRate !== 16000 && frame.sampleRate !== 24000) {
      return {
        ok: false,
        reason: 'invalid_sample_rate',
        detail: `Unsupported input sampleRate ${String(frame.sampleRate)}`,
      };
    }

    if (!Number.isInteger(frame.sequence) || frame.sequence < 0) {
      return {
        ok: false,
        reason: 'duplicate_or_late_sequence',
        detail: `Invalid negative or non-integer frame sequence ${frame.sequence}`,
      };
    }

    const pcmCheck = validatePcm16Bytes(frame.pcm, this.maxFrameBytes);
    if (!pcmCheck.ok) {
      return {
        ok: false,
        reason: 'invalid_pcm',
        detail: pcmCheck.detail,
      };
    }

    // A fresh client reconnect resets sequence to 0 after prior positive sequences;
    // duplicate 0->0, duplicate N->N, and non-zero rollbacks remain rejected.
    const isStreamReset =
      frame.sequence === 0 && this.lastSequence !== null && this.lastSequence > 0;

    if (!isStreamReset && this.lastSequence !== null && frame.sequence <= this.lastSequence) {
      return {
        ok: false,
        reason: 'duplicate_or_late_sequence',
        detail: `Frame sequence ${frame.sequence} is not strictly greater than ${this.lastSequence}`,
      };
    }

    const sequenceGap =
      this.lastSequence === null || isStreamReset
        ? 0
        : Math.max(0, frame.sequence - this.lastSequence - 1);
    this.lastSequence = frame.sequence;

    const sampleCount = frame.pcm.byteLength / 2;
    const normalized24kSamples =
      frame.sampleRate === 24000 ? sampleCount : Math.round((sampleCount * 24000) / frame.sampleRate);
    this.cumulativeSamplesAt24k += normalized24kSamples;

    return {
      ok: true,
      sequenceGap,
      cumulativeSamples: this.cumulativeSamplesAt24k,
      cumulativeMs: Math.round((this.cumulativeSamplesAt24k / 24000) * 1000),
    };
  }

  get observedMs(): number {
    return Math.round((this.cumulativeSamplesAt24k / 24000) * 1000);
  }
}

export interface BoundedQueueOptions<T> {
  maxItems: number;
  maxBytes?: number;
  maxAgeMs?: number;
  byteLengthOf?: (item: T) => number;
  now?: () => number;
  onDrop?: (info: { reason: 'max_items' | 'max_bytes' | 'max_age'; droppedCount: number }) => void;
}

interface QueueEntry<T> {
  item: T;
  bytes: number;
  enqueuedAt: number;
}

/**
 * Bounded FIFO queue enforcing item count, byte budget, and maximum item age
 * so provider backpressure never creates unbounded memory or stale catch-up lag.
 */
export class BoundedQueue<T> {
  private readonly entries: QueueEntry<T>[] = [];
  private totalBytes = 0;
  private readonly maxItems: number;
  private readonly maxBytes: number;
  private readonly maxAgeMs: number;
  private readonly byteLengthOf: (item: T) => number;
  private readonly now: () => number;
  private readonly onDrop?: BoundedQueueOptions<T>['onDrop'];

  constructor(options: BoundedQueueOptions<T>) {
    this.maxItems = Math.max(1, options.maxItems);
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    this.maxAgeMs = options.maxAgeMs ?? Number.POSITIVE_INFINITY;
    this.byteLengthOf = options.byteLengthOf ?? (() => 1);
    this.now = options.now ?? (() => Date.now());
    this.onDrop = options.onDrop;
  }

  private evictExpired(currentTime: number): void {
    if (!Number.isFinite(this.maxAgeMs)) return;
    let dropped = 0;
    while (this.entries.length > 0) {
      const head = this.entries[0];
      if (!head || currentTime - head.enqueuedAt <= this.maxAgeMs) {
        break;
      }
      this.entries.shift();
      this.totalBytes -= head.bytes;
      dropped += 1;
    }
    if (dropped > 0) {
      this.onDrop?.({ reason: 'max_age', droppedCount: dropped });
    }
  }

  push(item: T): boolean {
    const currentTime = this.now();
    this.evictExpired(currentTime);

    const bytes = Math.max(0, this.byteLengthOf(item));
    if (bytes > this.maxBytes) {
      this.onDrop?.({ reason: 'max_bytes', droppedCount: 1 });
      return false;
    }

    let droppedItems = 0;
    let dropReason: 'max_items' | 'max_bytes' = 'max_items';

    while (this.entries.length >= this.maxItems && this.entries.length > 0) {
      const removed = this.entries.shift()!;
      this.totalBytes -= removed.bytes;
      droppedItems += 1;
      dropReason = 'max_items';
    }

    while (this.totalBytes + bytes > this.maxBytes && this.entries.length > 0) {
      const removed = this.entries.shift()!;
      this.totalBytes -= removed.bytes;
      droppedItems += 1;
      dropReason = 'max_bytes';
    }

    if (droppedItems > 0) {
      this.onDrop?.({ reason: dropReason, droppedCount: droppedItems });
    }

    this.entries.push({ item, bytes, enqueuedAt: currentTime });
    this.totalBytes += bytes;
    return true;
  }

  shift(): T | undefined {
    this.evictExpired(this.now());
    const head = this.entries.shift();
    if (!head) return undefined;
    this.totalBytes -= head.bytes;
    return head.item;
  }

  drain(): T[] {
    this.evictExpired(this.now());
    const out = this.entries.map((entry) => entry.item);
    this.entries.length = 0;
    this.totalBytes = 0;
    return out;
  }

  clear(): void {
    this.entries.length = 0;
    this.totalBytes = 0;
  }

  get size(): number {
    return this.entries.length;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get oldestAgeMs(): number {
    const head = this.entries[0];
    if (!head) return 0;
    return Math.max(0, this.now() - head.enqueuedAt);
  }
}
