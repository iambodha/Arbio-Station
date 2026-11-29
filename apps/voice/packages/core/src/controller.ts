import type { CaseDraftSnapshot, ConversationMode, ExecutionTraceStep, GuestTicketStatusView, Guidance, Language, Role, RoomCredentials, SessionCreated, SessionSnapshot } from '@arbio-station/voice-contracts';
import { buildExport, type SessionExport } from './export';
import type { SessionPersistence } from './persistence';
import type { ContextPort, ProviderPort } from './ports';
import type { EventActor } from './records';
import { SessionRuntime, type OutboundAudio, type RuntimeSink } from './runtime';
import { SessionError, SessionStore } from './store';
import { buildSnapshot } from './views';

export interface ControllerOptions {
  providers: ProviderPort;
  context: ContextPort;
  persistence: SessionPersistence;
  unitId: string;
  /** Exact web origin used for invite links (fragment tokens only). */
  webOrigin: string;
  now?: () => number;
  warn?: (message: string) => void;
  /** Optional per-session provider view (e.g. local diagnostic recording); defaults to `providers`. */
  sessionProviders?: (sessionId: string) => ProviderPort;
}

/**
 * Owns the store and per-session runtimes and fans events out to subscribers (the socket hub).
 * All authorisation decisions are made from the role derived from the capability token.
 */
export class SessionController {
  readonly store: SessionStore;
  private readonly runtimes = new Map<string, SessionRuntime>();
  private readonly sinks = new Set<RuntimeSink>();
  private sweeper: NodeJS.Timeout | null = null;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;

  constructor(private readonly options: ControllerOptions) {
    this.now = options.now ?? Date.now;
    this.warn = options.warn ?? (() => undefined);
    this.store = new SessionStore({
      persistence: options.persistence, unitId: options.unitId, now: this.now,
      onChange: id => { for (const sink of this.sinks) sink.snapshotChanged(id); }
    });
  }

  get providers(): ProviderPort { return this.options.providers; }
  get context(): ContextPort { return this.options.context; }

  subscribe(sink: RuntimeSink): () => void {
    this.sinks.add(sink);
    return () => { this.sinks.delete(sink); };
  }

  private readonly fanout: RuntimeSink = {
    snapshotChanged: id => { for (const sink of this.sinks) sink.snapshotChanged(id); },
    guidance: (id, guidance: Guidance) => { for (const sink of this.sinks) sink.guidance(id, guidance); },
    audio: (id, audio: OutboundAudio) => { for (const sink of this.sinks) sink.audio(id, audio); },
    stopped: (id, epoch, recipients) => { for (const sink of this.sinks) sink.stopped(id, epoch, recipients); },
    caseDraft: (id, draft: CaseDraftSnapshot) => { for (const sink of this.sinks) sink.caseDraft?.(id, draft); },
    ticketStatus: (id, tickets: GuestTicketStatusView[]) => { for (const sink of this.sinks) sink.ticketStatus?.(id, tickets); },
    trace: (id, step: ExecutionTraceStep) => {
      for (const sink of this.sinks) {
        try { sink.trace?.(id, step); } catch { /* trace observers must never disrupt runtime */ }
      }
    }
  };

  async createSession(input: { id?: string; language: Language; humanLanguage: Language; transport: 'local' | 'vonage'; unitId?: string; reservationId?: string }): Promise<SessionCreated> {
    let transport: 'local' | 'vonage' = 'local';
    let vonageSessionId: string | undefined;
    let fallback: string | undefined;
    if (input.transport === 'vonage') {
      if (!this.providers.capabilities.vonage) fallback = 'Vonage requested but not configured; using local transport.';
      else {
        try {
          vonageSessionId = (await this.providers.createRoom()).sessionId;
          transport = 'vonage';
        } catch {
          fallback = 'Vonage room creation failed; using local transport.';
        }
      }
    }
    const created = this.store.create({
      ...(input.id !== undefined ? { id: input.id } : {}),
      language: input.language,
      humanLanguage: input.humanLanguage,
      transport,
      requestedTransport: input.transport,
      ...(vonageSessionId ? { vonageSessionId } : {}),
      ...(input.unitId !== undefined ? { unitId: input.unitId } : {}),
      ...(input.reservationId !== undefined ? { reservationId: input.reservationId } : {})
    });
    const { record, tokens } = created;
    if (fallback) {
      this.store.logEvent(record.id, 'transport_fallback', 'system', { reason: fallback });
      this.store.appendTranscript(record.id, {
        participantId: 'system', role: 'system', kind: 'notice', language: 'en', text: fallback, sourceIds: [], delivery: 'generated',
        recipient: 'operator', provider: 'arbio-station-core', modeEpoch: record.modeEpoch, final: true
      });
    }
    const origin = this.options.webOrigin.replace(/\/+$/, '');
    const link = (role: Role): string => `${origin}/?session=${encodeURIComponent(record.id)}&role=${role}#token=${tokens[role]}`;
    return {
      session: this.snapshot(record.id, 'operator'), tokens,
      links: { guest: link('guest'), human: link('human'), operator: link('operator') }
    };
  }

  /** Updates authoritative unit/reservation scope resolved from the central API before voice connects. */
  setSessionScope(id: string, scope: { unitId?: string; reservationId?: string }, role: Role = 'guest'): SessionSnapshot {
    this.store.setScope(id, scope);
    return this.snapshot(id, role);
  }

  authenticate(id: string, token: unknown): Role | null { return this.store.authenticate(id, token); }

  runtime(id: string): SessionRuntime {
    const record = this.store.get(id);
    if (!record) throw new SessionError('not_found', 'Session not found.');
    let runtime = this.runtimes.get(id);
    if (!runtime) {
      const providers = this.options.sessionProviders?.(id) ?? this.providers;
      runtime = new SessionRuntime(id, { store: this.store, providers, context: this.context, sink: this.fanout, now: this.now, warn: this.warn });
      this.runtimes.set(id, runtime);
    }
    return runtime;
  }

  /** Relays a confirmed central Station line to the session's guest (see SessionRuntime.stationLine). */
  stationLine(id: string, text: string): boolean {
    if (!this.isActive(id)) return false;
    return this.runtime(id).stationLine(text);
  }

  private healthFor(id: string): { health: ReturnType<SessionRuntime['providerHealth']>; demo: boolean } {
    const runtime = this.runtimes.get(id);
    if (runtime) return { health: runtime.providerHealth(), demo: runtime.isDemo() };
    const caps = this.providers.capabilities;
    return { health: this.providers.health(), demo: !(caps.voice && caps.supervisor && caps.transcription) };
  }

  snapshot(id: string, role: Role): SessionSnapshot {
    const record = this.store.get(id);
    if (!record) throw new SessionError('not_found', 'Session not found.');
    const { health, demo } = this.healthFor(id);
    return buildSnapshot(record, role, health, demo);
  }

  /** Private guidance; callers must have checked `can(role, 'viewGuidance')`. */
  guidance(id: string): Guidance[] {
    const record = this.store.get(id);
    if (!record) throw new SessionError('not_found', 'Session not found.');
    return record.guidance.map(g => ({ ...g }));
  }

  exportFor(id: string, role: Role): SessionExport {
    const record = this.store.get(id);
    if (!record) throw new SessionError('not_found', 'Session not found.');
    const { health, demo } = this.healthFor(id);
    return buildExport(record, role, health, this.providers.capabilities, demo, new Date(this.now()).toISOString());
  }

  async setMode(id: string, mode: ConversationMode, actor: EventActor): Promise<SessionSnapshot> {
    const record = this.store.get(id);
    if (!record) throw new SessionError('not_found', 'Session not found.');
    if (record.status !== 'active') throw new SessionError('session_ended', 'Session has ended.');
    // Interpretation between identical languages would open no stream, so both sides would hear
    // nothing while health looked fine. Refuse explicitly; direct mode is the honest choice.
    if (mode === 'translated' && record.language === record.humanLanguage) {
      throw new SessionError('same_language', 'Guest and support languages are the same; use direct mode instead of translation.');
    }
    await this.runtime(id).setMode(mode, actor);
    return this.snapshot(id, 'operator');
  }

  async end(id: string, actor: EventActor, reason: string): Promise<void> {
    const record = this.store.get(id);
    if (!record) throw new SessionError('not_found', 'Session not found.');
    const runtime = this.runtimes.get(id);
    if (runtime) await runtime.end(actor, reason);
    else if (record.status === 'active') this.store.end(id, actor, reason);
    this.store.flush();
  }

  async room(id: string, role: Role): Promise<RoomCredentials> {
    const record = this.store.get(id);
    if (!record || record.transport !== 'vonage' || !record.vonageSessionId || !this.providers.capabilities.vonage) return { provider: 'local' };
    try {
      const token = await this.providers.createRoomToken(record.vonageSessionId, role);
      const room: RoomCredentials = { provider: 'vonage', sessionId: record.vonageSessionId, token };
      if (this.providers.vonageApplicationId) room.applicationId = this.providers.vonageApplicationId;
      return room;
    } catch {
      // The session may have been purged/ended during the await; never throw from here.
      if (this.store.get(id)) this.store.logEvent(id, 'room_token_failed', 'system', { role });
      return { provider: 'local' };
    }
  }

  /** Ends inactive sessions and purges expired ones (their tokens stop authenticating). */
  async sweep(): Promise<{ inactive: string[]; purged: string[] }> {
    const result = this.store.sweep();
    for (const id of result.inactive) await this.end(id, 'system', 'inactivity').catch(() => undefined);
    for (const id of result.purged) {
      await this.end(id, 'system', 'expired').catch(() => undefined);
      this.runtimes.delete(id);
      this.store.purge(id);
      for (const sink of this.sinks) sink.snapshotChanged(id);
    }
    return result;
  }

  startSweeper(intervalMs = 60_000): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => { void this.sweep(); }, intervalMs);
    this.sweeper.unref();
  }

  /** Bounded shutdown: closes every provider stream (sessions stay resumable), then flushes persistence. */
  async shutdown(): Promise<void> {
    if (this.sweeper) { clearInterval(this.sweeper); this.sweeper = null; }
    await Promise.all([...this.runtimes.values()].map(runtime => runtime.suspend().catch(() => undefined)));
    this.runtimes.clear();
    this.store.flush();
  }

  isActive(id: string): boolean { return this.store.get(id)?.status === 'active'; }
}
