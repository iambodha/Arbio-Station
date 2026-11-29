/**
 * Pushes each voice session's transcript to the API (`POST /intake/conversations`, CONTRACTS.md §4)
 * so staff read it in the ticket detail:
 * - at session start (no turns yet),
 * - when new final turns appear (debounced; append-only, the turn id is the transcript item id),
 * - at the end, with a summary and the real ticket ids.
 *
 * Every text passes the storage code guard (no codes, no Wi-Fi password). Delivery goes through the
 * outbox; one pending upsert per conversation carries every turn not yet acknowledged, so a newer
 * upsert can replace an older pending one without losing turns.
 */
import type { ConversationUpsert, TranscriptTurn } from '@arbio-station/api-client';
import type { SessionRecord, TranscriptRecord } from '@arbio-station/core';
import type { CodeGuard } from './arbio/codeGuard.ts';
import type { Outbox, OutboxItem } from './outbox.ts';

export interface ConversationSyncOptions {
  outbox: Outbox;
  guard: CodeGuard;
  record: (sessionId: string) => SessionRecord | undefined;
  ticketIds: (sessionId: string) => string[];
  summary: (sessionId: string) => string | null;
  debounceMs?: number;
}

interface State {
  acknowledged: Set<string>;
  /** Turn ids in the upsert currently queued (acknowledged once delivered). */
  inFlight: Map<string, string[]>;
  timer: NodeJS.Timeout | null;
  ended: boolean;
  /** Send even without new turns (start, end, take over, ticket link). */
  force: boolean;
  handledBy: ConversationUpsert['handledBy'];
}

const MAX_TURN_CHARS = 4_000;

export class ConversationSync {
  private readonly states = new Map<string, State>();
  private readonly debounceMs: number;

  constructor(private readonly options: ConversationSyncOptions) {
    this.debounceMs = options.debounceMs ?? 2_000;
  }

  private state(sessionId: string): State {
    let state = this.states.get(sessionId);
    if (!state) {
      state = { acknowledged: new Set(), inFlight: new Map(), timer: null, ended: false, force: false, handledBy: { kind: 'ai' } };
      this.states.set(sessionId, state);
    }
    return state;
  }

  /** Session created: announce the conversation right away (no turns yet). */
  started(sessionId: string): void {
    this.push(sessionId, true);
  }

  /** Who is talking to the guest now (the AI, or the staff member who took over). */
  setHandledBy(sessionId: string, handledBy: ConversationUpsert['handledBy']): void {
    const state = this.state(sessionId);
    state.handledBy = handledBy;
    state.force = true;
    this.schedule(sessionId, true);
  }

  /** Any session change: new final turns are pushed after the debounce; the end immediately. */
  changed(sessionId: string): void {
    const record = this.options.record(sessionId);
    if (!record || record.verification !== 'guest_token') return;
    const state = this.state(sessionId);
    if (record.status === 'ended') {
      if (state.ended) return;
      state.ended = true;
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      this.push(sessionId, true);
      return;
    }
    // Cheap on every change: the turn scan happens once per debounce window.
    this.schedule(sessionId, false);
  }

  /** Pushes now (e.g. right after a ticket was opened, so the link appears quickly). */
  flush(sessionId: string): void {
    const state = this.states.get(sessionId);
    if (state?.timer) { clearTimeout(state.timer); state.timer = null; }
    this.push(sessionId, true);
  }

  private schedule(sessionId: string, force: boolean): void {
    const state = this.state(sessionId);
    if (force) state.force = true;
    if (state.timer) return;
    state.timer = setTimeout(() => { state.timer = null; this.push(sessionId, false); }, this.debounceMs);
    state.timer.unref?.();
  }

  private pendingTurns(record: SessionRecord, state: State): TranscriptRecord[] {
    return record.transcript.filter(item =>
      item.final && !item.supersededBy && !state.acknowledged.has(item.id) && this.isTurn(item)
    );
  }

  /** Spoken or typed words of the guest, the assistant and staff. Notices and renditions are not turns. */
  private isTurn(item: TranscriptRecord): boolean {
    if (!item.text.trim()) return false;
    if (item.recipient === 'operator') return false;
    if (item.kind === 'original') return item.role === 'guest' || item.role === 'human';
    if (item.kind === 'assistant') return item.role === 'arbio-station';
    return false;
  }

  private toTurn(sessionId: string, item: TranscriptRecord, staffName: string | null): TranscriptTurn {
    const speaker: TranscriptTurn['speaker'] = item.role === 'guest' ? 'guest' : item.role === 'human' ? 'staff' : 'station';
    return {
      id: item.id,
      at: item.timestamp,
      speaker,
      speakerName: speaker === 'staff' ? staffName : null,
      text: this.options.guard.forStorage(sessionId, item.text).slice(0, MAX_TURN_CHARS),
      originalText: null,
      language: item.language,
    };
  }

  private push(sessionId: string, force: boolean): void {
    const record = this.options.record(sessionId);
    if (!record || record.verification !== 'guest_token') return;
    const state = this.state(sessionId);
    // Every turn not yet acknowledged, including those of a replaced pending upsert.
    const turns = this.pendingTurns(record, state);
    const queuedIds = [...state.inFlight.values()].flat();
    const nothingNew = turns.every(turn => queuedIds.includes(turn.id));
    if (!force && !state.force && nothingNew) return;
    state.force = false;
    const staffName = state.handledBy.kind === 'staff' ? state.handledBy.name : null;
    const ended = record.status === 'ended';
    const summary = ended ? this.options.summary(sessionId) : null;
    const body: ConversationUpsert = {
      schemaVersion: 1,
      conversationId: record.id,
      voiceSessionId: record.id,
      channel: 'voice',
      status: ended ? 'ended' : 'active',
      reservationId: record.reservationId ?? null,
      unitId: record.unitId,
      language: record.language,
      startedAt: record.createdAt,
      endedAt: ended ? record.endedAt ?? record.lastActivityAt : null,
      summary: summary ? this.options.guard.forStorage(sessionId, summary) : null,
      turns: turns.map(item => this.toTurn(sessionId, item, staffName)),
      ticketIds: this.options.ticketIds(sessionId),
      handledBy: ended ? { kind: 'ai' } : state.handledBy,
    };
    const item = this.options.outbox.enqueue({
      kind: 'conversation', body, meta: { sessionId }, coalesceKey: `conversation:${record.id}`
    });
    state.inFlight.clear();
    state.inFlight.set(item.id, body.turns.map(turn => turn.id));
  }

  /** Outbox hook: an upsert was stored; its turns never need sending again. */
  delivered(item: OutboxItem): void {
    if (item.kind !== 'conversation') return;
    const state = this.states.get(item.meta.sessionId);
    if (!state) return;
    for (const id of state.inFlight.get(item.id) ?? []) state.acknowledged.add(id);
    state.inFlight.delete(item.id);
  }

  /** The session was purged: nothing more will be sent for it. */
  forget(sessionId: string): void {
    const state = this.states.get(sessionId);
    if (state?.timer) clearTimeout(state.timer);
    this.states.delete(sessionId);
  }

  close(): void {
    for (const state of this.states.values()) if (state.timer) clearTimeout(state.timer);
  }
}
