import type { ConversationMode, CoverageGap, Guidance, Language, Role, ScreenCard, SessionAccess, TranscriptItem } from '@arbio-station/voice-protocol';
import { constantTimeEqualHex, createCapabilityToken, hashToken, isWellFormedToken, randomId, roleForToken } from './capabilities';
import { LIMITS } from './limits';
import type { SessionPersistence } from './persistence';
import type { EventActor, GrantedToken, ParticipantRecord, SessionEvent, SessionRecord, TranscriptRecord } from './records';

export type NewTranscriptItem = Omit<TranscriptItem, 'id' | 'sessionId' | 'revision' | 'timestamp'>;

export interface CreateSessionInput {
  language: Language; humanLanguage: Language; transport: 'local' | 'vonage';
  requestedTransport?: 'local' | 'vonage'; vonageSessionId?: string;
  unitId?: string; reservationId?: string;
  /** The reservation and unit came from the API for a verified guest token. */
  verification?: 'guest_token';
  timeZone?: string;
}

/** Most granted tokens kept per session (expired ones are pruned first). */
const MAX_GRANTED_TOKENS = 50;

const UNIT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;

export interface StoreOptions {
  persistence: SessionPersistence;
  unitId: string;
  now?: () => number;
  onChange?: (sessionId: string) => void;
}

export class SessionError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

/** Lifecycle and authority evidence that noisy events can never crowd out. */
const PROTECTED_EVENTS = new Set([
  'session_started', 'session_ended', 'mode_committed', 'transport_fallback', 'transcript_corrected',
  'document_ingested', 'document_approved'
]);
/** Repetitive control/telemetry events coalesced per actor within a short window. */
const COALESCED_EVENTS = new Set([
  'stop_speaking', 'microphone_muted', 'microphone_unmuted', 'audio_frames_missing', 'input_stream_started',
  'provider_error', 'participant_joined', 'participant_left', 'room_token_failed', 'supervisor_failed', 'context_unavailable',
  'provider_interrupted', 'provider_reconnect', 'playback_partial'
]);

/**
 * Authoritative session state. Every visible mutation bumps `version`, persists (debounced)
 * and notifies listeners. Transcript evidence is append-only except for in-flight partials
 * and observed delivery state; corrections of final items create superseding revisions.
 */
export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();
  /** Transcript text characters per session (all revisions), enforced against a byte budget. */
  private readonly textChars = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly options: StoreOptions) {
    this.now = options.now ?? Date.now;
    for (const record of options.persistence.load()) {
      this.sessions.set(record.id, record);
      this.textChars.set(record.id, record.transcript.reduce((sum, item) => sum + item.text.length, 0));
    }
    // Provider connections and sockets do not survive a restart: record the gap honestly.
    for (const record of this.sessions.values()) {
      if (record.status !== 'active') continue;
      for (const participant of record.participants) participant.connected = false;
      const gap = this.openGap(record.id, 'Server restarted; live media between last activity and restart was not processed.');
      gap.startedAt = record.lastActivityAt;
      gap.endedAt = this.iso();
    }
  }

  private iso(): string { return new Date(this.now()).toISOString(); }

  private changed(record: SessionRecord, bumpVersion = true): void {
    if (bumpVersion) record.version += 1;
    record.lastActivityAt = this.iso();
    const id = record.id;
    this.options.persistence.schedule(id, () => this.sessions.get(id));
    this.options.onChange?.(id);
  }

  private require(id: string): SessionRecord {
    const record = this.sessions.get(id);
    if (!record) throw new SessionError('not_found', 'Session not found.');
    return record;
  }

  private requireActive(id: string): SessionRecord {
    const record = this.require(id);
    if (record.status !== 'active') throw new SessionError('session_ended', 'Session has ended.');
    return record;
  }

  all(): SessionRecord[] { return [...this.sessions.values()]; }
  get(id: string): SessionRecord | undefined { return this.sessions.get(id); }
  activeCount(): number { return this.all().filter(r => r.status === 'active').length; }

  create(input: CreateSessionInput): { record: SessionRecord; tokens: SessionAccess } {
    let unitId = this.options.unitId;
    if (input.unitId !== undefined) {
      if (input.unitId.length === 0 || input.unitId.length > 80 || !UNIT_ID_PATTERN.test(input.unitId)) {
        throw new SessionError('invalid_unit', 'Invalid unitId.');
      }
      unitId = input.unitId;
    }
    if (input.reservationId !== undefined && (input.reservationId.length === 0 || input.reservationId.length > 120)) {
      throw new SessionError('invalid_reservation', 'Invalid reservationId.');
    }
    if (this.activeCount() >= LIMITS.maxActiveSessions) throw new SessionError('capacity', 'Too many active sessions.');
    if (this.sessions.size >= LIMITS.maxStoredSessions) this.purgeOldestEnded();
    if (this.sessions.size >= LIMITS.maxStoredSessions) throw new SessionError('capacity', 'Session storage full.');
    const tokens: SessionAccess = { guest: createCapabilityToken(), human: createCapabilityToken(), operator: createCapabilityToken() };
    const now = this.iso();
    const record: SessionRecord = {
      id: randomId('ses'), unitId, createdAt: now, status: 'active', mode: 'ai', modeEpoch: 0, version: 0,
      language: input.language, humanLanguage: input.humanLanguage, transport: input.transport,
      requestedTransport: input.requestedTransport ?? input.transport,
      tokenHashes: { guest: hashToken(tokens.guest), human: hashToken(tokens.human), operator: hashToken(tokens.operator) },
      participants: [], transcript: [], guidance: [], cards: [], gaps: [], events: [], lastActivityAt: now, storageLimited: false
    };
    if (input.reservationId !== undefined) record.reservationId = input.reservationId;
    if (input.verification) record.verification = input.verification;
    if (input.timeZone) record.timeZone = input.timeZone;
    if (input.vonageSessionId) record.vonageSessionId = input.vonageSessionId;
    this.sessions.set(record.id, record);
    this.logEvent(record.id, 'session_started', 'system', {
      transport: record.transport,
      requestedTransport: record.requestedTransport,
      unitId: record.unitId,
      ...(record.reservationId ? { reservationId: record.reservationId } : {})
    });
    return { record, tokens };
  }

  /** Role is derived only from the presented token (the session's own, or one granted to staff). */
  authenticate(id: string, token: unknown): Role | null {
    return this.authenticateDetailed(id, token)?.role ?? null;
  }

  /** Like `authenticate`, plus the staff identity when the token came from a join grant. */
  authenticateDetailed(id: string, token: unknown): { role: Role; staff?: { staffId: string; name: string } } | null {
    const record = this.sessions.get(id);
    if (!record) return null;
    const role = roleForToken(record.tokenHashes, token);
    if (role) return { role };
    if (!isWellFormedToken(token) || !record.grantedTokens?.length) return null;
    const digest = hashToken(token);
    const now = this.now();
    let found: GrantedToken | undefined;
    for (const granted of record.grantedTokens) {
      if (constantTimeEqualHex(granted.hash, digest) && Date.parse(granted.expiresAt) > now) found = granted;
    }
    return found ? { role: found.role, staff: { staffId: found.staffId, name: found.name } } : null;
  }

  /**
   * Mints a token for one staff member in this one session (from a verified join grant). The raw
   * token is returned once; only its hash is kept.
   */
  grantToken(id: string, role: 'human' | 'operator', staff: { staffId: string; name: string }, expiresAt: Date): string {
    const record = this.requireActive(id);
    const nowMs = this.now();
    const kept = (record.grantedTokens ?? []).filter(t => Date.parse(t.expiresAt) > nowMs);
    while (kept.length >= MAX_GRANTED_TOKENS) kept.shift();
    const token = createCapabilityToken();
    kept.push({ role, hash: hashToken(token), expiresAt: expiresAt.toISOString(), staffId: clip(staff.staffId, 120), name: clip(staff.name, 120) });
    record.grantedTokens = kept;
    this.logEvent(id, 'staff_token_granted', 'system', { role, staffId: clip(staff.staffId, 120) });
    this.changed(record, false);
    return token;
  }

  touch(id: string): void {
    const record = this.sessions.get(id);
    if (record) record.lastActivityAt = this.iso();
  }

  /**
   * Appends to the bounded event log. Lifecycle/authority events may use reserved capacity that
   * noisy control/telemetry events cannot consume; repetitive noisy events from the same actor
   * are coalesced into a `repeated` counter instead of new entries.
   */
  logEvent(id: string, type: string, actor: EventActor, detail?: SessionEvent['detail']): void {
    const record = this.require(id);
    const protectedEvent = PROTECTED_EVENTS.has(type);
    const nowMs = this.now();
    if (!protectedEvent && COALESCED_EVENTS.has(type)) {
      for (let i = record.events.length - 1; i >= Math.max(0, record.events.length - 20); i -= 1) {
        const previous = record.events[i]!;
        if (nowMs - Date.parse(previous.at) > LIMITS.eventCoalesceMs) break;
        if (previous.type !== type || previous.actor !== actor) continue;
        const merged: NonNullable<SessionEvent['detail']> = { ...previous.detail };
        merged.repeated = (typeof merged.repeated === 'number' ? merged.repeated : 1) + 1;
        if (typeof detail?.missing === 'number') merged.missing = (typeof merged.missing === 'number' ? merged.missing : 0) + detail.missing;
        merged.lastAt = this.iso();
        previous.detail = merged;
        this.changed(record, false);
        return;
      }
    }
    const cap = protectedEvent ? LIMITS.maxEvents : LIMITS.maxEvents - LIMITS.reservedEvents;
    if (record.events.length >= cap) {
      record.storageLimited = true;
      return;
    }
    const event: SessionEvent = { id: randomId('evt'), at: this.iso(), type, actor, modeEpoch: record.modeEpoch };
    if (detail) event.detail = detail;
    record.events.push(event);
    this.changed(record, false);
  }

  // ---- participants ----------------------------------------------------------------------

  participantFor(id: string, role: Role): ParticipantRecord | undefined {
    return this.require(id).participants.find(p => p.role === role);
  }

  join(id: string, role: Role): ParticipantRecord {
    const record = this.requireActive(id);
    let participant = record.participants.find(p => p.role === role);
    const language = role === 'guest' ? record.language : record.humanLanguage;
    if (!participant) {
      participant = { id: randomId(`p_${role}`), role, language, joinedAt: this.iso(), muted: false, connected: true };
      record.participants.push(participant);
    } else {
      participant.connected = true;
      delete participant.leftAt;
    }
    this.changed(record);
    this.logEvent(id, 'participant_joined', role, { participantId: participant.id });
    return participant;
  }

  leave(id: string, role: Role): void {
    const record = this.sessions.get(id);
    const participant = record?.participants.find(p => p.role === role);
    if (!record || !participant || !participant.connected) return;
    participant.connected = false;
    participant.leftAt = this.iso();
    this.changed(record);
    this.logEvent(id, 'participant_left', role, { participantId: participant.id });
  }

  setMuted(id: string, role: Role, muted: boolean): ParticipantRecord {
    const record = this.requireActive(id);
    const participant = record.participants.find(p => p.role === role);
    if (!participant) throw new SessionError('not_joined', 'Participant has not joined.');
    if (participant.muted !== muted) {
      participant.muted = muted;
      this.changed(record);
      this.logEvent(id, muted ? 'microphone_muted' : 'microphone_unmuted', role, { participantId: participant.id });
    }
    return participant;
  }

  // ---- mode / epoch ----------------------------------------------------------------------

  /** Increments the mode epoch first so that any in-flight output stamped earlier is stale. */
  changeMode(id: string, mode: ConversationMode, actor: EventActor): number {
    const record = this.requireActive(id);
    const previous = record.mode;
    record.mode = mode;
    record.modeEpoch += 1;
    this.changed(record);
    this.logEvent(id, 'mode_committed', actor, { from: previous, to: mode, modeEpoch: record.modeEpoch });
    return record.modeEpoch;
  }

  // ---- transcript ------------------------------------------------------------------------

  /** Item-count and per-session text-byte budget; exceeding either records an explicit gap. */
  private canAppend(record: SessionRecord, addChars: number): boolean {
    const used = this.textChars.get(record.id) ?? 0;
    if (record.transcript.length < LIMITS.maxTranscriptItems && used + addChars <= LIMITS.maxSessionTextChars) return true;
    record.storageLimited = true;
    this.openGap(record.id, 'Transcript storage limit reached; later speech not recorded.');
    return false;
  }

  private addChars(id: string, delta: number): void {
    this.textChars.set(id, Math.max(0, (this.textChars.get(id) ?? 0) + delta));
  }

  /** Characters of transcript text currently stored for a session (budget accounting). */
  textUsage(id: string): number { return this.textChars.get(id) ?? 0; }

  appendTranscript(id: string, input: NewTranscriptItem): TranscriptRecord | null {
    const record = this.requireActive(id);
    const text = clip(input.text, LIMITS.maxTextLength);
    if (!this.canAppend(record, text.length)) return null;
    const item: TranscriptRecord = {
      ...input, id: randomId('itm'), sessionId: id, revision: 0, timestamp: this.iso(),
      text, sourceIds: input.sourceIds.slice(0, LIMITS.maxSourceIdsPerItem),
      versionAt: record.version + 1
    };
    delete item.supersedes;
    record.transcript.push(item);
    this.addChars(id, text.length);
    this.changed(record);
    return item;
  }

  /** Updates an in-flight (non-final) item. Final items are immutable evidence. */
  updatePartial(id: string, itemId: string, patch: { text: string; final: boolean; endMs?: number; delivery?: TranscriptItem['delivery'] }): TranscriptRecord | null {
    const record = this.requireActive(id);
    const item = record.transcript.find(i => i.id === itemId);
    if (!item || item.final || item.supersededBy) return null;
    const text = clip(patch.text, LIMITS.maxTextLength);
    const delta = text.length - item.text.length;
    if (delta > 0 && (this.textChars.get(id) ?? 0) + delta > LIMITS.maxSessionTextChars) {
      // Over budget: finalise what we already hold rather than growing it.
      record.storageLimited = true;
      this.openGap(id, 'Transcript storage limit reached; later speech not recorded.');
      item.final = true;
      item.revision += 1;
      this.changed(record);
      return null;
    }
    this.addChars(id, delta);
    item.text = text;
    item.final = patch.final;
    item.revision += 1;
    if (patch.endMs !== undefined) item.endMs = patch.endMs;
    if (patch.delivery) item.delivery = patch.delivery;
    item.versionAt = record.version + 1;
    this.changed(record);
    return item;
  }

  /** Records a correction of a final item as a new revision, preserving the original. */
  correctTranscript(id: string, itemId: string, text: string, provider: string): TranscriptRecord {
    const record = this.requireActive(id);
    const original = record.transcript.find(i => i.id === itemId);
    if (!original) throw new SessionError('not_found', 'Transcript item not found.');
    if (original.supersededBy) throw new SessionError('superseded', 'Transcript item already superseded.');
    const clipped = clip(text, LIMITS.maxTextLength);
    if (!this.canAppend(record, clipped.length)) throw new SessionError('storage_limited', 'Transcript storage limit reached.');
    this.addChars(id, clipped.length);
    const revision: TranscriptRecord = {
      ...original, id: randomId('itm'), text: clipped, revision: original.revision + 1,
      supersedes: original.id, timestamp: this.iso(), provider, final: true, versionAt: record.version + 1
    };
    delete revision.supersededBy;
    original.supersededBy = revision.id;
    record.transcript.push(revision);
    this.changed(record);
    this.logEvent(id, 'transcript_corrected', 'system', { itemId: original.id, revisionId: revision.id });
    return revision;
  }

  getItem(id: string, itemId: string): TranscriptRecord | undefined {
    return this.require(id).transcript.find(i => i.id === itemId);
  }

  /** Observed delivery. Rendered/interrupted are terminal; generation is not playback. */
  setDelivery(id: string, itemId: string, delivery: 'queued' | 'rendered' | 'partial' | 'interrupted', actor: EventActor): boolean {
    const record = this.require(id);
    const item = record.transcript.find(i => i.id === itemId);
    if (!item) return false;
    if (item.delivery === 'rendered' || item.delivery === 'interrupted') return false;
    if (delivery === 'queued' && item.delivery !== 'generated') return false;
    if (item.delivery === delivery) return true; // repeated claim: no new evidence, no event
    item.delivery = delivery;
    this.changed(record);
    this.logEvent(id, `playback_${delivery}`, actor, { itemId });
    return true;
  }

  // ---- gaps ------------------------------------------------------------------------------

  /**
   * Opens (or returns the matching open) coverage gap. `noisy` gaps (client-influenced markers
   * such as missing frames or backlog) cannot consume the capacity reserved for resource gaps.
   */
  openGap(id: string, reason: string, participantId?: string, options: { noisy?: boolean } = {}): CoverageGap {
    const record = this.require(id);
    const existing = record.gaps.find(g => !g.endedAt && g.reason === reason && g.participantId === participantId);
    if (existing) return existing;
    const gap: CoverageGap = { id: randomId('gap'), startedAt: this.iso(), reason: clip(reason, 500) };
    if (participantId) gap.participantId = participantId;
    const cap = options.noisy ? LIMITS.maxGaps - LIMITS.reservedGaps : LIMITS.maxGaps;
    if (record.gaps.length >= cap) {
      record.storageLimited = true;
      return gap;
    }
    record.gaps.push(gap);
    this.changed(record);
    return gap;
  }

  closeGaps(id: string, predicate: (gap: CoverageGap) => boolean = () => true): void {
    const record = this.sessions.get(id);
    if (!record) return;
    let touched = false;
    for (const gap of record.gaps) {
      if (!gap.endedAt && predicate(gap)) { gap.endedAt = this.iso(); touched = true; }
    }
    if (touched) this.changed(record);
  }

  // ---- guidance / cards ------------------------------------------------------------------

  addGuidance(id: string, guidance: Guidance): void {
    const record = this.require(id);
    if (record.guidance.length >= LIMITS.maxGuidance) record.guidance.shift();
    record.guidance.push(guidance);
    this.changed(record, false);
    this.logEvent(id, `guidance_${guidance.status}`, 'system', {
      guidanceId: guidance.id, basedOnVersion: guidance.basedOnVersion, ...(guidance.discardReason ? { reason: guidance.discardReason } : {})
    });
  }

  addCard(id: string, card: ScreenCard): void {
    const record = this.requireActive(id);
    if (record.cards.length >= LIMITS.maxCards) record.cards.shift();
    record.cards.push(card);
    this.changed(record);
  }

  upsertCard(id: string, card: ScreenCard): void {
    const record = this.requireActive(id);
    const existingIdx = record.cards.findIndex(c => c.id === card.id);
    if (existingIdx >= 0) {
      record.cards.splice(existingIdx, 1);
    } else if (record.cards.length >= LIMITS.maxCards) {
      record.cards.shift();
    }
    record.cards.push(card);
    this.changed(record);
  }

  // ---- lifecycle -------------------------------------------------------------------------

  /** Idempotent. Closes open gaps and marks participants disconnected. */
  end(id: string, actor: EventActor, reason: string): SessionRecord {
    const record = this.require(id);
    if (record.status === 'ended') return record;
    record.status = 'ended';
    record.endedAt = this.iso();
    for (const participant of record.participants) {
      if (participant.connected) { participant.connected = false; participant.leftAt = record.endedAt; }
    }
    for (const gap of record.gaps) if (!gap.endedAt) gap.endedAt = record.endedAt;
    for (const guidance of record.guidance) {
      if (guidance.status === 'pending') { guidance.status = 'discarded'; guidance.discardReason = 'session ended'; }
    }
    this.changed(record);
    this.logEvent(id, 'session_ended', actor, { reason });
    return record;
  }

  /**
   * Returns sessions to end for inactivity and purges sessions past TTL (tokens become invalid
   * because the record and its token digests are removed).
   */
  sweep(): { inactive: string[]; purged: string[] } {
    const now = this.now();
    const inactive: string[] = [];
    const purged: string[] = [];
    for (const record of this.sessions.values()) {
      const age = now - Date.parse(record.createdAt);
      if (age > LIMITS.sessionTtlMs) { purged.push(record.id); continue; }
      const idle = now - Date.parse(record.lastActivityAt);
      const abandoned = !record.participants.some(p => p.connected);
      if (record.status === 'active' && abandoned && idle > LIMITS.inactivityMs) inactive.push(record.id);
    }
    return { inactive, purged };
  }

  purge(id: string): void {
    if (!this.sessions.delete(id)) return;
    this.textChars.delete(id);
    // Retention: an expired session's file (and its token digests) is removed.
    this.options.persistence.schedule(id, () => undefined);
  }

  private purgeOldestEnded(): void {
    const oldest = this.all().filter(r => r.status === 'ended').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (oldest) this.purge(oldest.id);
  }

  flush(): void { this.options.persistence.flush(); }
}
