import type { ServerEvent } from '@arbio-station/voice-contracts';
import { base64ToUint8Array, pcm16ToFloat32, resampleFloat32Block } from './pcm';
import type { PlaybackState } from '../lib/sessionReducer';

export type PlaybackDelivery = 'rendered' | 'partial' | 'interrupted';
export type EnqueueResult = 'queued' | 'rejected-stale-epoch' | 'rejected-inactive' | 'rejected-empty' | 'rejected-too-large' | 'rejected-rate';

interface PlaybackEntry {
  queueId: number;
  itemId?: string;
  modeEpoch: number;
  pcm: Uint8Array;
  sourceSampleRate: number;
  durationMs: number;
  cancelled: boolean;
  started: boolean;
  startTime: number;
}

interface ItemPlaybackState {
  /** Transcript finality only; it is not evidence that generated audio ended. */
  transcriptEndBoundary: boolean;
  /** Reserved for a real protocol-level end-of-audio signal. None exists in the current socket contract. */
  audioEndKnown: boolean;
  completedChunks: number;
  heardAny: boolean;
  completeImpossible: boolean;
  closedByStop: boolean;
  lastDelivery?: PlaybackDelivery;
  terminalDelivery?: 'rendered' | 'interrupted';
}

export interface PlaybackControllerCallbacks {
  onState: (state: PlaybackState) => void;
  onAcknowledgement: (itemId: string, delivery: PlaybackDelivery) => void;
}

export interface PlaybackControllerOptions {
  maxBufferedMs?: number;
  maxBytes?: number;
}

type AudioEvent = Extract<ServerEvent, { type: 'audio' }>;

// Gemini streams generated speech faster than real time, so a long reply legitimately
// queues tens of seconds ahead. A 5 s cap silently dropped the oldest chunks, which the
// guest heard as skipped words and sentences. Interruption/stop still clears the queue.
const DEFAULT_MAX_BUFFERED_MS = 180_000;
const DEFAULT_MAX_BYTES = 512_000; // per chunk
const SCHEDULE_LOOKAHEAD_SECONDS = 0.25;

/** Validates playback admission before touching WebAudio. Wrong-recipient filtering is performed by the session router. */
export function validatePlaybackEvent(input: {
  event: AudioEvent;
  currentModeEpoch: number;
  sessionActive: boolean;
  maxBytes?: number;
}): EnqueueResult {
  const { event, currentModeEpoch, sessionActive, maxBytes = DEFAULT_MAX_BYTES } = input;
  if (!sessionActive) return 'rejected-inactive';
  if (event.modeEpoch !== currentModeEpoch) return 'rejected-stale-epoch';
  if (!Number.isFinite(event.sampleRate) || event.sampleRate < 8_000 || event.sampleRate > 96_000) return 'rejected-rate';
  if (event.pcm.length === 0) return 'rejected-empty';
  // Base64 expands by about 4/3; this conservative estimate avoids decoding a known oversize payload.
  if (Math.floor(event.pcm.length * 0.75) > maxBytes) return 'rejected-too-large';
  return 'queued';
}

export function cancellationDelivery(started: boolean): PlaybackDelivery {
  return started ? 'partial' : 'interrupted';
}

/**
 * Sample-rate-aware generated-audio queue. It never touches the capture graph and
 * deliberately drops stale epochs even if a provider cancellation races the mode change.
 *
 * A PCM chunk is only a chunk. Whole-item `rendered` is sent only after real
 * end-of-audio evidence for that transcript item and after every chunk associated
 * with it here has drained. The current shared socket protocol has no end-of-audio
 * marker: transcript finality can precede trailing provider audio, so it never
 * creates a rendered claim. Continuous streams therefore remain `partial` or
 * unacknowledged rather than fabricating a completed hearing.
 */
export class PlaybackController {
  private audioContext: AudioContext | null = null;
  private queue: PlaybackEntry[] = [];
  private active = new Map<number, { entry: PlaybackEntry; source: AudioBufferSourceNode }>();
  private items = new Map<string, ItemPlaybackState>();
  private nextQueueId = 1;
  private nextStartTime = 0;
  private scheduleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private currentEpoch = 0;
  private readonly maxBufferedMs: number;
  private readonly maxBytes: number;

  constructor(
    private readonly callbacks: PlaybackControllerCallbacks,
    options: PlaybackControllerOptions = {}
  ) {
    this.maxBufferedMs = options.maxBufferedMs ?? DEFAULT_MAX_BUFFERED_MS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  setModeEpoch(epoch: number): void {
    if (epoch === this.currentEpoch) return;
    this.currentEpoch = epoch;
    this.cancelWhere((entry) => entry.modeEpoch !== epoch, true);
  }

  /**
   * Records transcript finality for caption/end-boundary bookkeeping only.
   *
   * This deliberately does not evaluate or acknowledge `rendered`: in the current
   * protocol a final transcript snapshot can be emitted before trailing PCM chunks
   * for the same item. Without a per-item end-of-audio event or chunk sequence,
   * final text is not evidence that audio generation or delivery ended.
   */
  markItemEndBoundary(itemId: string): void {
    if (this.disposed) return;
    this.itemState(itemId).transcriptEndBoundary = true;
  }

  /**
   * Records real end-of-audio evidence for an item. No caller exists today because
   * the shared socket contract does not expose such a marker; this narrow seam keeps
   * the distinction testable without pretending transcript finality is that marker.
   */
  markItemAudioEnd(itemId: string): void {
    if (this.disposed) return;
    this.itemState(itemId).audioEndKnown = true;
    this.evaluateItem(itemId);
  }

  /**
   * A socket blackout has no replay or per-item chunk continuity. Any item that was
   * pending or partially heard when the transport left the connected state may have
   * irrecoverably lost chunks, so cap it at partial even if later chunks arrive.
   */
  noteTransportLoss(): void {
    if (this.disposed) return;
    for (const itemId of this.items.keys()) {
      if (!this.hasPlaybackEvidence(itemId)) continue;
      this.noteItemTransportLoss(itemId);
    }
  }

  /**
   * Caps one transcript-known item after transport loss. The session controller uses this
   * for current-epoch generated items because, without audio end/sequence evidence, the
   * client cannot know that generation had not overlapped the blackout merely because no
   * chunk had arrived yet.
   */
  noteItemTransportLoss(itemId: string): void {
    if (this.disposed) return;
    const state = this.itemState(itemId);
    if (state.terminalDelivery || state.closedByStop) return;
    state.completeImpossible = true;
    this.evaluateItem(itemId);
  }

  /** Item IDs with pending or observed playback, used to scope a participant stop to known in-flight output. */
  itemIdsWithPlaybackEvidence(): string[] {
    return [...this.items.keys()].filter((itemId) => this.hasPlaybackEvidence(itemId));
  }

  /**
   * Accounts for generated audio deliberately suppressed after a participant stop.
   * A suppressed chunk must never disappear silently into a later complete-render claim.
   */
  noteItemSuppressed(itemId: string): void {
    if (this.disposed) return;
    const state = this.itemState(itemId);
    state.completeImpossible = true;
    state.closedByStop = true;
    if (!state.terminalDelivery) this.acknowledgeItem(itemId, cancellationDelivery(state.heardAny));
  }

  enqueue(event: AudioEvent): EnqueueResult {
    if (this.disposed) return 'rejected-inactive';
    const sessionActive = true;
    const validation = validatePlaybackEvent({ event, currentModeEpoch: this.currentEpoch, sessionActive, maxBytes: this.maxBytes });
    if (validation !== 'queued') {
      if ((validation === 'rejected-too-large' || validation === 'rejected-empty') && event.itemId) this.noteItemLoss(event.itemId);
      return validation;
    }

    let pcm: Uint8Array;
    try {
      pcm = base64ToUint8Array(event.pcm);
    } catch {
      if (event.itemId) this.noteItemLoss(event.itemId);
      return 'rejected-empty';
    }
    if (pcm.length === 0 || pcm.length > this.maxBytes) {
      if (event.itemId) this.noteItemLoss(event.itemId);
      return pcm.length === 0 ? 'rejected-empty' : 'rejected-too-large';
    }

    const entry: PlaybackEntry = {
      queueId: this.nextQueueId,
      modeEpoch: event.modeEpoch,
      pcm,
      sourceSampleRate: event.sampleRate,
      durationMs: (pcm.length / 2 / event.sampleRate) * 1000,
      cancelled: false,
      started: false,
      startTime: 0
    };
    this.nextQueueId += 1;
    if (event.itemId) {
      entry.itemId = event.itemId;
      this.itemState(event.itemId);
    }

    this.enforceQueueBudget(entry.durationMs);
    this.queue.push(entry);
    this.updateState();
    void this.ensureContextAndSchedule();
    return 'queued';
  }

  /** Must be called from a user gesture when the browser blocks autoplay. */
  async unlock(): Promise<boolean> {
    if (this.disposed) return false;
    const context = this.ensureContext();
    try {
      if (context.state === 'suspended') await context.resume();
    } catch {
      this.updateState();
      return false;
    }
    const running = context.state === 'running';
    if (running) this.schedule();
    this.updateState();
    return running;
  }

  cancelEpoch(epoch: number): void {
    this.cancelWhere((entry) => entry.modeEpoch === epoch, true);
  }

  stopAll(acknowledge = true): void {
    this.cancelWhere(() => true, acknowledge);
    this.nextStartTime = 0;
    this.updateState();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stopAll(false);
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    this.scheduleTimer = null;
    const context = this.audioContext;
    this.audioContext = null;
    this.items.clear();
    if (context && context.state !== 'closed') {
      try {
        await context.close();
      } catch {
        // Browser close races are non-fatal during idempotent cleanup.
      }
    }
    this.updateState();
  }

  private itemState(itemId: string): ItemPlaybackState {
    let state = this.items.get(itemId);
    if (!state) {
      state = { transcriptEndBoundary: false, audioEndKnown: false, completedChunks: 0, heardAny: false, completeImpossible: false, closedByStop: false };
      this.items.set(itemId, state);
    }
    return state;
  }

  private noteItemLoss(itemId: string): void {
    const state = this.itemState(itemId);
    state.completeImpossible = true;
    this.evaluateItem(itemId);
  }

  private hasPlaybackEvidence(itemId: string): boolean {
    const state = this.itemState(itemId);
    return state.heardAny || state.completedChunks > 0 || this.hasPendingEntries(itemId);
  }

  private hasPendingEntries(itemId: string): boolean {
    if (this.queue.some((entry) => entry.itemId === itemId && !entry.cancelled)) return true;
    for (const { entry } of this.active.values()) {
      if (entry.itemId === itemId && !entry.cancelled) return true;
    }
    return false;
  }

  /**
   * Conservative item-level acknowledgement. Chunk completion can upgrade evidence
   * to partial immediately, but rendered requires real end-of-audio evidence, no
   * pending chunk and no lost/cancelled chunk. Transcript finality is intentionally
   * absent from this test. Absence of an acknowledgement means unknown.
   */
  private evaluateItem(itemId: string): void {
    const state = this.itemState(itemId);
    if (state.terminalDelivery || state.closedByStop) return;

    if (state.audioEndKnown && !this.hasPendingEntries(itemId) && !state.completeImpossible && state.completedChunks > 0) {
      this.acknowledgeItem(itemId, 'rendered');
      return;
    }

    if (state.heardAny) this.acknowledgeItem(itemId, 'partial');
  }

  private acknowledgeItem(itemId: string, delivery: PlaybackDelivery): void {
    const state = this.itemState(itemId);
    if (state.terminalDelivery || state.lastDelivery === delivery) return;
    if (delivery === 'rendered' && (state.completeImpossible || state.closedByStop)) return;
    state.lastDelivery = delivery;
    if (delivery === 'rendered' || delivery === 'interrupted') state.terminalDelivery = delivery;
    this.callbacks.onAcknowledgement(itemId, delivery);
  }

  private ensureContext(): AudioContext {
    if (!this.audioContext) {
      this.audioContext = new AudioContext({ latencyHint: 'interactive' });
      this.audioContext.addEventListener('statechange', () => {
        if (!this.disposed) {
          if (this.audioContext?.state === 'running') this.schedule();
          this.updateState();
        }
      });
    }
    return this.audioContext;
  }

  private async ensureContextAndSchedule(): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') {
      // Do not claim playback or discard audio merely because autoplay is blocked.
      this.updateState();
      return;
    }
    this.schedule();
  }

  private enforceQueueBudget(incomingDurationMs: number): void {
    let queuedDuration = this.queue.reduce((total, entry) => total + entry.durationMs, 0) + incomingDurationMs;
    while (queuedDuration > this.maxBufferedMs && this.queue.length > 0) {
      const dropped = this.queue.shift();
      if (!dropped) break;
      queuedDuration -= dropped.durationMs;
      dropped.cancelled = true;
      if (dropped.itemId) this.noteItemLoss(dropped.itemId);
    }
  }

  private schedule(): void {
    if (this.disposed) return;
    const context = this.audioContext;
    if (!context || context.state !== 'running') {
      this.updateState();
      return;
    }

    if (this.nextStartTime < context.currentTime) this.nextStartTime = context.currentTime + 0.015;

    while (this.queue.length > 0 && this.nextStartTime <= context.currentTime + SCHEDULE_LOOKAHEAD_SECONDS) {
      const entry = this.queue.shift();
      if (!entry) break;
      if (entry.cancelled || entry.modeEpoch !== this.currentEpoch) {
        if (entry.itemId) this.noteItemLoss(entry.itemId);
        continue;
      }

      const input = pcm16ToFloat32(entry.pcm);
      const output = resampleFloat32Block(input, entry.sourceSampleRate, context.sampleRate);
      if (output.length === 0) {
        entry.cancelled = true;
        if (entry.itemId) this.noteItemLoss(entry.itemId);
        continue;
      }

      const buffer = context.createBuffer(1, output.length, context.sampleRate);
      const channel = new Float32Array(output.length);
      channel.set(output);
      buffer.copyToChannel(channel, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const startTime = Math.max(this.nextStartTime, context.currentTime + 0.005);
      entry.started = true;
      entry.startTime = startTime;
      this.active.set(entry.queueId, { entry, source });
      source.onended = () => this.completeEntry(entry.queueId);
      try {
        source.start(startTime);
      } catch {
        this.active.delete(entry.queueId);
        entry.cancelled = true;
        if (entry.itemId) this.noteItemLoss(entry.itemId);
        continue;
      }
      this.nextStartTime = startTime + buffer.duration;
    }

    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    if (this.queue.length > 0 || this.active.size > 0) {
      this.scheduleTimer = setTimeout(() => this.schedule(), 50);
    }
    this.updateState();
  }

  private completeEntry(queueId: number): void {
    const active = this.active.get(queueId);
    if (!active) return;
    this.active.delete(queueId);
    active.source.disconnect();
    if (!active.entry.cancelled && !this.disposed) {
      const itemId = active.entry.itemId;
      if (itemId) {
        const state = this.itemState(itemId);
        state.completedChunks += 1;
        state.heardAny = true;
        this.evaluateItem(itemId);
      }
    }
    this.updateState();
    if (this.queue.length > 0) this.schedule();
  }

  private cancelWhere(predicate: (entry: PlaybackEntry) => boolean, acknowledge: boolean): void {
    const affectedItems = new Set<string>();
    const noteStopped = (entry: PlaybackEntry, audible: boolean): void => {
      if (!entry.itemId) return;
      const state = this.itemState(entry.itemId);
      state.completeImpossible = true;
      state.closedByStop = true;
      if (audible) state.heardAny = true;
      affectedItems.add(entry.itemId);
    };

    const retained: PlaybackEntry[] = [];
    for (const entry of this.queue) {
      if (predicate(entry)) {
        entry.cancelled = true;
        noteStopped(entry, false);
      } else {
        retained.push(entry);
      }
    }
    this.queue = retained;

    for (const { entry, source } of this.active.values()) {
      if (!predicate(entry)) continue;
      entry.cancelled = true;
      const context = this.audioContext;
      const audible = context ? context.currentTime >= entry.startTime : entry.started;
      noteStopped(entry, audible);
      try {
        source.stop();
      } catch {
        // Already ended; completion handling is guarded by the active map.
      }
    }

    if (acknowledge) {
      for (const itemId of affectedItems) {
        const state = this.itemState(itemId);
        if (state.terminalDelivery) continue;
        // Interrupted is correct only when no audible part of the item started.
        // Once any chunk/part rendered, the whole item is conservatively partial.
        this.acknowledgeItem(itemId, cancellationDelivery(state.heardAny));
      }
    }
    this.updateState();
  }

  private updateState(): void {
    if (this.disposed) {
      this.callbacks.onState('idle');
      return;
    }
    const context = this.audioContext;
    if (context?.state === 'suspended' && (this.queue.length > 0 || this.active.size > 0)) {
      this.callbacks.onState('blocked');
    } else if (this.active.size > 0) {
      this.callbacks.onState('playing');
    } else if (this.queue.length > 0) {
      this.callbacks.onState('queued');
    } else {
      this.callbacks.onState('idle');
    }
  }
}
