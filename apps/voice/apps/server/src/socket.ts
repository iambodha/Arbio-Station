import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  clientCommandSchema,
  type CaseDraftSnapshot,
  type ClientCommand,
  type ExecutionTraceStep,
  type GuestTicketStatusView,
  type Guidance,
  type Role,
  type ScreenCard,
  type ServerEvent
} from '@arbio-station/voice-contracts';
import { can, isSafeId, LIMITS, SessionError, type OutboundAudio, type RuntimeSink, type SessionController } from '@arbio-station/core';
import { clientKey, hostAllowed, originAllowed, RateLimiter, type OriginPolicy } from './guards';
import { sanitizeDraftForGuest } from './v2t';

/** Time source for snapshot pacing (the byte budget and its flush timers). */
export interface PacingClock {
  now(): number;
  /** Runs `fn` after `ms`; returns a cancel function. Must not keep the process alive. */
  schedule(fn: () => void, ms: number): () => void;
}

const systemPacingClock: PacingClock = {
  now: () => Date.now(),
  schedule: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  }
};

export interface SocketHubOptions {
  controller: SessionController;
  policy: OriginPolicy;
  authTimeoutMs?: number;
  heartbeatMs?: number;
  maxPayloadBytes?: number;
  /** Default: wall clock and setTimeout. Tests inject a manual clock to pace deterministically. */
  pacingClock?: PacingClock;
  onRuntimeTrace?: (sessionId: string, step: ExecutionTraceStep) => void;
  warn?: (message: string) => void;
}

interface Client {
  ws: WebSocket;
  sessionId: string;
  ip: string;
  role: Role | null;
  state: 'awaiting_auth' | 'authenticating' | 'ready' | 'closed';
  authTimer: NodeJS.Timeout | null;
  alive: boolean;
  window: { start: number; count: number; strikes: number };
  lastErrors: Map<string, number>;
}

const SOCKET_PATH = /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})\/socket$/;
const CLOSE = { authTimeout: 4401, unauthorized: 4401, policy: 4400, replaced: 4409, ended: 4410, overload: 4429, tryAgain: 1013 } as const;
const MAX_OPERATOR_SOCKETS = 3;
const MAX_BUFFERED_AUDIO = 2 * 1024 * 1024;
const MAX_MESSAGES_PER_SECOND = 120;
/** Item IDs remembered per session+recipient as actually dispatched (playback claim evidence). */
const MAX_DISPATCHED_ITEMS = 2_000;
/** Normal in-flight rejections during mode/mute/reconnect transitions: dropped silently. */
const TRANSITIONAL_AUDIO = new Set(['muted', 'stale_epoch', 'stale_sequence', 'not_in_conversation']);
/** Snapshot pacing (see `snapshotChanged`). Snapshots stay complete; only their frequency adapts. */
const SNAPSHOT_MIN_MS = 40;
const SNAPSHOT_BYTES_PER_SECOND = 256 * 1024;
/** How far ahead of the byte budget a lifecycle change may flush (on top of one snapshot's own cost). */
const SNAPSHOT_URGENT_LEAD_MS = 2_000;
const MAX_BUFFERED_SNAPSHOT = 1024 * 1024;

const budgetMs = (bytes: number): number => Math.ceil(bytes * 1000 / SNAPSHOT_BYTES_PER_SECOND);
/** Bytes on the wire: ws sends text frames as UTF-8, not UTF-16 code units (`string.length`). */
const wireBytes = (payload: string): number => Buffer.byteLength(payload, 'utf8');

function reject(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * WebSocket session hub. Authentication is the first message (never the URL); the role is
 * derived from the token alone. Implements RuntimeSink so every outbound event is filtered
 * per recipient here.
 */
export class SocketHub implements RuntimeSink {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<Client>();
  private readonly snapshotTimers = new Map<string, { cancel: () => void; dueAt: number }>();
  private readonly snapshotPacing = new Map<string, { bytes: number; signature: string; budgetAt: number }>();
  /** Per-card-object version: the store only ever pushes new card objects, so identity is content. */
  private readonly cardVersions = new WeakMap<ScreenCard, number>();
  private cardVersion = 0;
  private readonly backlogMarks = new Map<string, number>();
  private readonly dispatched = new Map<string, Set<string>>();
  private readonly upgradeLimiter = new RateLimiter(60, 60_000);
  private readonly authFailures = new RateLimiter(20, 60_000);
  private readonly heartbeat: NodeJS.Timeout;
  private readonly unsubscribe: () => void;
  private readonly authTimeoutMs: number;
  private readonly warn: (message: string) => void;
  private readonly pacing: PacingClock;

  constructor(private readonly options: SocketHubOptions) {
    this.authTimeoutMs = options.authTimeoutMs ?? 5_000;
    this.pacing = options.pacingClock ?? systemPacingClock;
    this.warn = options.warn ?? (() => undefined);
    this.wss = new WebSocketServer({ noServer: true, maxPayload: options.maxPayloadBytes ?? 160 * 1024, perMessageDeflate: false });
    this.unsubscribe = options.controller.subscribe(
      options.onRuntimeTrace
        ? {
            snapshotChanged: id => this.snapshotChanged(id),
            guidance: (id, guidance) => this.guidance(id, guidance),
            audio: (id, audio) => this.audio(id, audio),
            stopped: (id, epoch, recipients) => this.stopped(id, epoch, recipients),
            caseDraft: (id, draft) => this.caseDraft(id, draft),
            ticketStatus: (id, tickets) => this.ticketStatus(id, tickets),
            trace: (id, step) => {
              try { options.onRuntimeTrace?.(id, step); } catch { /* trace observers must never disrupt runtime */ }
              this.trace(id, step);
            }
          }
        : this
    );
    this.heartbeat = setInterval(() => this.ping(), options.heartbeatMs ?? 30_000);
    this.heartbeat.unref();
  }

  private get controller(): SessionController { return this.options.controller; }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = req.url ?? '';
    // Tokens must never travel in URLs: any query string is refused outright.
    if (url.includes('?')) return reject(socket, 400, 'Bad Request');
    const match = SOCKET_PATH.exec(url);
    if (!match?.[1]) return reject(socket, 404, 'Not Found');
    if (!hostAllowed(req, this.options.policy)) return reject(socket, 421, 'Misdirected Request');
    if (!originAllowed(req, this.options.policy)) return reject(socket, 403, 'Forbidden');
    if (!this.upgradeLimiter.take(clientKey(req))) return reject(socket, 429, 'Too Many Requests');
    const sessionId = match[1];
    this.wss.handleUpgrade(req, socket, head, ws => this.accept(ws, sessionId, clientKey(req)));
  }

  private accept(ws: WebSocket, sessionId: string, ip: string): void {
    const client: Client = {
      ws, sessionId, ip, role: null, state: 'awaiting_auth', authTimer: null, alive: true,
      window: { start: Date.now(), count: 0, strikes: 0 }, lastErrors: new Map()
    };
    this.clients.add(client);
    client.authTimer = setTimeout(() => {
      client.authTimer = null;
      if (client.state === 'authenticating') {
        // Valid capability, but room credentials did not arrive in time: retryable, not an auth failure.
        this.error(client, 'room_unavailable', 'The room is not available yet; reconnecting.');
        this.closeClient(client, CLOSE.tryAgain, 'room credentials timed out');
        return;
      }
      this.error(client, 'auth_timeout', 'Authenticate within the allowed time.');
      this.closeClient(client, CLOSE.authTimeout, 'authentication timeout');
    }, this.authTimeoutMs);
    ws.on('pong', () => { client.alive = true; });
    // Last-resort guard: a rejected handler must never become an unhandled rejection.
    ws.on('message', (data, isBinary) => {
      this.onMessage(client, data, isBinary).catch(() => { this.warn('Socket message handler failed.'); this.closeClient(client, 1011, 'internal error'); });
    });
    ws.on('close', () => this.onClose(client));
    ws.on('error', () => this.closeClient(client, 1011, 'socket error'));
  }

  private send(client: Client, event: ServerEvent): boolean {
    return this.sendRaw(client, JSON.stringify(event));
  }

  private sendRaw(client: Client, payload: string): boolean {
    if (client.state === 'closed' || client.ws.readyState !== client.ws.OPEN) return false;
    try { client.ws.send(payload); return true; } catch { this.closeClient(client, 1011, 'send failed'); return false; }
  }

  private error(client: Client, code: string, message: string, throttleMs = 0): void {
    if (throttleMs > 0) {
      const now = Date.now();
      const last = client.lastErrors.get(code) ?? 0;
      if (now - last < throttleMs) return;
      client.lastErrors.set(code, now);
    }
    this.send(client, { type: 'error', code, message });
  }

  private onClose(client: Client): void {
    if (client.state === 'closed') return;
    const hadPresence = this.holdsPresence(client);
    client.state = 'closed';
    if (client.authTimer) { clearTimeout(client.authTimer); client.authTimer = null; }
    this.clients.delete(client);
    if (hadPresence) this.departed(client);
  }

  /**
   * A ready socket holds presence; so does an authenticating one that may have replaced the
   * previous socket of its role (whose own departure was deliberately suppressed). Without this,
   * a replacement dying mid-authentication would leave a ghost participant and running streams.
   */
  private holdsPresence(client: Client): boolean {
    return client.state === 'ready' || (client.state === 'authenticating' && client.role !== null);
  }

  /** Presence is removed only when no other ready socket holds the same role. */
  private departed(client: Client): void {
    const role = client.role;
    if (!role || role === 'operator') return;
    const stillPresent = [...this.clients].some(c => c.sessionId === client.sessionId && c.role === role && c.state === 'ready');
    if (stillPresent || !this.controller.isActive(client.sessionId)) return;
    this.controller.store.leave(client.sessionId, role);
    void this.controller.runtime(client.sessionId).participantLeft();
  }

  private overLimit(client: Client): boolean {
    const now = Date.now();
    if (now - client.window.start >= 1000) {
      if (client.window.count <= MAX_MESSAGES_PER_SECOND) client.window.strikes = 0;
      client.window = { start: now, count: 0, strikes: client.window.strikes };
    }
    client.window.count += 1;
    if (client.window.count === MAX_MESSAGES_PER_SECOND + 1) {
      client.window.strikes += 1;
      if (client.window.strikes >= 3) { this.closeClient(client, CLOSE.overload, 'message rate exceeded'); return true; }
    }
    return client.window.count > MAX_MESSAGES_PER_SECOND;
  }

  private async onMessage(client: Client, data: RawData, isBinary: boolean): Promise<void> {
    if (client.state === 'closed') return;
    if (this.overLimit(client)) { this.error(client, 'rate_limited', 'Too many messages.', 1000); return; }
    if (isBinary) { this.error(client, 'invalid_command', 'Binary frames are not accepted.'); return; }
    let parsed: ClientCommand;
    try {
      const result = clientCommandSchema.safeParse(JSON.parse(data.toString()));
      if (!result.success) throw new Error('invalid');
      parsed = result.data;
    } catch {
      if (client.state === 'awaiting_auth') { this.closeClient(client, CLOSE.policy, 'authenticate first'); return; }
      this.error(client, 'invalid_command', 'Command did not match the protocol.', 500);
      return;
    }
    if (client.state === 'awaiting_auth') {
      if (parsed.type !== 'authenticate') { this.closeClient(client, CLOSE.policy, 'authenticate first'); return; }
      try {
        await this.authenticate(client, parsed.token);
      } catch {
        // e.g. the session was purged while a room credential was being issued.
        this.warn('Socket authentication failed.');
        this.closeClient(client, CLOSE.ended, 'session unavailable');
      }
      return;
    }
    if (client.state === 'authenticating') { this.error(client, 'not_ready', 'Authentication in progress.', 500); return; }
    if (client.state !== 'ready' || !client.role) return;
    try {
      await this.dispatch(client, client.role, parsed);
    } catch (error) {
      if (error instanceof SessionError) this.error(client, error.code, error.message);
      else { this.warn('Socket command failed.'); this.error(client, 'internal', 'Command failed.'); }
    }
  }

  private async authenticate(client: Client, token: string): Promise<void> {
    client.state = 'authenticating';
    // The auth timer keeps running until `ready`: it also bounds room credential issuance
    // (e.g. a hanging Vonage token call), so sockets cannot accumulate in `authenticating`.
    const role = this.controller.authenticate(client.sessionId, token);
    if (!role) {
      if (!this.authFailures.take(client.ip)) { this.closeClient(client, CLOSE.overload, 'too many attempts'); return; }
      this.error(client, 'unauthorized', 'Invalid session capability.');
      this.closeClient(client, CLOSE.unauthorized, 'unauthorized');
      return;
    }
    client.role = role;
    if (!this.controller.isActive(client.sessionId)) {
      // Charged like any other snapshot; under reconnect churn the close code alone says "ended".
      const payload = this.snapshotPayload(client.sessionId, role);
      if (this.admitDirectSnapshot(client.sessionId, payload)) this.sendRaw(client, payload);
      this.closeClient(client, CLOSE.ended, 'session ended');
      return;
    }
    const peers = [...this.clients].filter(c => c !== client && c.sessionId === client.sessionId && c.role === role && c.state !== 'closed');
    if (role === 'operator') {
      if (peers.length >= MAX_OPERATOR_SOCKETS) { this.closeClient(client, CLOSE.overload, 'too many operator connections'); return; }
    } else {
      // One live socket per media participant keeps sequence/epoch tracking deterministic.
      for (const peer of peers) { peer.role = null; this.closeClient(peer, CLOSE.replaced, 'replaced by newer connection'); }
    }
    const room = await this.controller.room(client.sessionId, role);
    if ((client.state as Client['state']) === 'closed') return; // timed out, replaced or disconnected meanwhile
    if (!this.controller.isActive(client.sessionId)) { this.closeClient(client, CLOSE.ended, 'session ended'); return; }
    if (client.authTimer) { clearTimeout(client.authTimer); client.authTimer = null; }
    client.state = 'ready';
    if (role !== 'operator') {
      this.controller.store.join(client.sessionId, role);
      // A new socket is a new stream generation: its sequence numbering restarts.
      this.controller.runtime(client.sessionId).resetInputStream(role);
    }
    this.send(client, { type: 'ready', role, room });
    // First load is immediate while the session is within its byte budget. Under reconnect churn
    // the socket (already `ready`) instead receives the next paced flush, so connects cannot
    // bypass the bound.
    const payload = this.snapshotPayload(client.sessionId, role);
    if (this.admitDirectSnapshot(client.sessionId, payload)) this.sendRaw(client, payload);
    else this.snapshotChanged(client.sessionId);
    if (role !== 'operator') void this.controller.runtime(client.sessionId).participantJoined();
  }

  private async dispatch(client: Client, role: Role, command: ClientCommand): Promise<void> {
    const id = client.sessionId;
    switch (command.type) {
      case 'authenticate':
        this.error(client, 'already_authenticated', 'Socket is already authenticated.');
        return;
      case 'audio': {
        if (!can(role, 'sendAudio') || role === 'operator') { this.error(client, 'forbidden', 'This role cannot send audio.', 2000); return; }
        const rejection = this.controller.runtime(id).handleAudio(role, command);
        // Frames already in flight during a normal mode/mute transition are expected
        // to be rejected. They must not leave a persistent error on the guest screen.
        // Malformed input (bad PCM, a future epoch, rate abuse) is still reported.
        if (rejection && !TRANSITIONAL_AUDIO.has(rejection)) this.error(client, rejection, 'Audio frame was not processed.', 2000);
        return;
      }
      case 'text': {
        if (!can(role, 'typeText') || role === 'operator') { this.error(client, 'forbidden', 'This role cannot send text.'); return; }
        const rejection = this.controller.runtime(id).handleText(role, command.text, command.language);
        if (rejection) this.error(client, rejection, 'Text was not accepted.');
        return;
      }
      case 'mode':
        if (!can(role, 'changeMode')) { this.error(client, 'forbidden', 'Only the operator can change modes.'); return; }
        await this.controller.setMode(id, command.mode, role);
        return;
      case 'mute':
        if (!can(role, 'mute')) { this.error(client, 'forbidden', 'This role has no microphone.'); return; }
        this.controller.store.setMuted(id, role, command.muted);
        return;
      case 'stop':
        if (!can(role, 'stopSpeaking')) { this.error(client, 'forbidden', 'Not allowed.'); return; }
        this.controller.runtime(id).stop(role);
        return;
      case 'end':
        if (!can(role, 'endSession')) { this.error(client, 'forbidden', 'Not allowed.'); return; }
        await this.controller.end(id, role, 'ended by participant');
        this.sessionEnded(id);
        return;
      case 'playback': {
        const item = this.controller.store.getItem(id, command.itemId);
        // A claim is only credible for an item whose audio this hub actually sent to this role
        // (not one dropped by backpressure, suppressed, or a text-only reply).
        const valid = item !== undefined && (role === 'guest' || role === 'human') && item.recipient === role
          && (item.kind === 'assistant' || item.kind === 'translation') && this.wasDispatched(id, role, command.itemId);
        // While the item is still being generated, more audio can follow: "rendered" can only
        // mean the chunks received so far, so it is recorded as partial (rendered is terminal).
        const delivery = command.delivery === 'rendered' && item && !item.final ? 'partial' : command.delivery;
        if (!valid || !this.controller.store.setDelivery(id, command.itemId, delivery, role)) {
          this.error(client, 'invalid_playback', 'Playback claim does not match an item delivered to this participant.', 500);
        }
        return;
      }
      case 'signal': {
        if (!can(role, 'signal') || role === 'operator') { this.error(client, 'forbidden', 'This role cannot signal.'); return; }
        const target = role === 'guest' ? 'human' : 'guest';
        if (command.target !== target) { this.error(client, 'forbidden', 'Signals may only go to the other participant.'); return; }
        let size = 0;
        try { size = JSON.stringify(command.data ?? null).length; } catch { size = Infinity; }
        if (size > LIMITS.maxSignalBytes) { this.error(client, 'invalid_command', 'Signal too large.'); return; }
        const recipients = [...this.clients].filter(c => c.sessionId === id && c.role === target && c.state === 'ready');
        if (recipients.length === 0) { this.error(client, 'peer_unavailable', 'The other participant is not connected.', 1000); return; }
        for (const peer of recipients) this.send(peer, { type: 'signal', from: role, data: command.data });
        return;
      }
    }
  }

  /** Sends final snapshots and closes every socket for an ended session. */
  sessionEnded(sessionId: string): void {
    this.flushSnapshot(sessionId);
    for (const client of [...this.clients]) if (client.sessionId === sessionId) this.closeClient(client, CLOSE.ended, 'session ended');
    this.forgetSession(sessionId);
  }

  private clientsFor(sessionId: string): Client[] {
    return [...this.clients].filter(c => c.sessionId === sessionId && c.state === 'ready' && c.role);
  }

  // ---- RuntimeSink ------------------------------------------------------------------------

  /**
   * Snapshots are always complete and the latest one supersedes earlier ones, so pacing them
   * never loses state. Every flush is charged to a per-session byte budget (a virtual clock,
   * `budgetAt`, advancing by size / SNAPSHOT_BYTES_PER_SECOND), so per-client fan-out is bounded
   * by that rate however large snapshots get; the delay is derived from bytes with no fixed cap
   * (it is bounded only by the snapshot size LIMITS allow).
   * Ordinary changes (e.g. streaming partial captions) wait for the budget. Lifecycle changes
   * (status, mode/epoch, presence, mute, card replacement) flush within SNAPSHOT_MIN_MS while the
   * budget is at most SNAPSHOT_URGENT_LEAD_MS plus one snapshot ahead; a lifecycle flood (e.g.
   * mute toggling) therefore falls back to the same byte rate instead of amplifying fan-out.
   */
  snapshotChanged(sessionId: string): void {
    const pacing = this.snapshotPacing.get(sessionId);
    const now = this.pacing.now();
    let dueAt = now + SNAPSHOT_MIN_MS;
    // The final snapshot of an ended session is sent once and closes every socket: never paced.
    if (pacing && this.controller.isActive(sessionId)) {
      const urgent = pacing.signature !== this.lifecycleSignature(sessionId);
      const lead = urgent ? SNAPSHOT_URGENT_LEAD_MS + budgetMs(pacing.bytes) : 0;
      dueAt = Math.max(dueAt, pacing.budgetAt - lead);
    }
    const delay = dueAt - now;
    const scheduled = this.snapshotTimers.get(sessionId);
    if (scheduled) {
      if (scheduled.dueAt <= now + delay) return;
      scheduled.cancel(); // a lifecycle change must not wait behind a paced flush
    }
    const cancel = this.pacing.schedule(() => { this.snapshotTimers.delete(sessionId); this.flushSnapshot(sessionId); }, delay);
    this.snapshotTimers.set(sessionId, { cancel, dueAt: now + delay });
  }

  private lifecycleSignature(sessionId: string): string {
    const record = this.controller.store.get(sessionId);
    if (!record) return 'missing';
    const people = record.participants.map(p => `${p.role}:${p.connected ? 1 : 0}${p.muted ? 'm' : ''}`).join(',');
    // Card versions, not just the count: at the card cap a replacement keeps the length unchanged.
    const cards = record.cards.map(card => this.versionOf(card)).join(',');
    return `${record.status}|${record.mode}|${record.modeEpoch}|${people}|${cards}`;
  }

  private versionOf(card: ScreenCard): number {
    let version = this.cardVersions.get(card);
    if (version === undefined) { version = ++this.cardVersion; this.cardVersions.set(card, version); }
    return version;
  }

  private snapshotPayload(sessionId: string, role: Role): string {
    return JSON.stringify({ type: 'snapshot', session: this.controller.snapshot(sessionId, role) } satisfies ServerEvent);
  }

  /**
   * A snapshot sent to one socket outside a paced flush (connect time) is admitted under the same
   * rule as a lifecycle flush and charged to the session's byte budget, so later fan-out absorbs
   * its cost. Returns false, charging nothing, when the budget is already too far ahead.
   */
  private admitDirectSnapshot(sessionId: string, payload: string): boolean {
    const bytes = wireBytes(payload);
    const now = this.pacing.now();
    const pacing = this.snapshotPacing.get(sessionId);
    if (pacing && pacing.budgetAt - now > SNAPSHOT_URGENT_LEAD_MS + budgetMs(bytes)) return false;
    this.snapshotPacing.set(sessionId, {
      bytes: pacing?.bytes ?? bytes,
      // Other sockets have not seen this snapshot: keep the last flushed signature so a pending
      // lifecycle change stays urgent for them.
      signature: pacing?.signature ?? this.lifecycleSignature(sessionId),
      budgetAt: Math.max(pacing?.budgetAt ?? now, now) + budgetMs(bytes)
    });
    return true;
  }

  private flushSnapshot(sessionId: string): void {
    const scheduled = this.snapshotTimers.get(sessionId);
    if (scheduled) { scheduled.cancel(); this.snapshotTimers.delete(sessionId); }
    const record = this.controller.store.get(sessionId);
    const final = !record || record.status === 'ended';
    // Serialised once per role, not once per socket.
    const payloads = new Map<Role, string>();
    let largest = 0;
    let congested = false;
    for (const client of this.clientsFor(sessionId)) {
      if (!record) { this.closeClient(client, CLOSE.ended, 'session expired'); continue; }
      const role = client.role!;
      let payload = payloads.get(role);
      if (payload === undefined) {
        payload = this.snapshotPayload(sessionId, role);
        payloads.set(role, payload);
        largest = Math.max(largest, wireBytes(payload));
      }
      // A slow socket is not handed ever more multi-MB copies; it gets the latest one later.
      if (!final && client.ws.bufferedAmount > MAX_BUFFERED_SNAPSHOT) { congested = true; continue; }
      this.sendRaw(client, payload);
    }
    if (record && !final) {
      const previous = this.snapshotPacing.get(sessionId);
      const now = this.pacing.now();
      // Unused budget does not accumulate into a burst: the clock restarts from now when idle.
      const budgetAt = Math.max(previous?.budgetAt ?? now, now) + budgetMs(largest);
      this.snapshotPacing.set(sessionId, { bytes: largest, signature: this.lifecycleSignature(sessionId), budgetAt });
      if (congested) this.snapshotChanged(sessionId);
    }
    if (final) {
      for (const client of [...this.clients]) if (client.sessionId === sessionId) this.closeClient(client, CLOSE.ended, record ? 'session ended' : 'session expired');
      this.forgetSession(sessionId);
    }
  }

  guidance(sessionId: string, guidance: Guidance): void {
    for (const client of this.clientsFor(sessionId)) {
      if (can(client.role!, 'viewGuidance')) this.send(client, { type: 'guidance', guidance });
    }
  }

  audio(sessionId: string, audio: OutboundAudio): void {
    const pcm = Buffer.from(audio.pcm.buffer, audio.pcm.byteOffset, audio.pcm.byteLength).toString('base64');
    for (const client of this.clientsFor(sessionId)) {
      if (client.role !== audio.recipient) continue;
      if (client.ws.bufferedAmount > MAX_BUFFERED_AUDIO) {
        this.recordBacklog(sessionId, audio.recipient);
        continue;
      }
      const event: ServerEvent = { type: 'audio', pcm, sampleRate: audio.sampleRate, modeEpoch: audio.modeEpoch, recipient: audio.recipient, source: audio.source };
      if (audio.itemId) event.itemId = audio.itemId;
      if (this.send(client, event) && audio.itemId) this.markDispatched(sessionId, audio.recipient, audio.itemId);
    }
  }

  private markDispatched(sessionId: string, role: 'guest' | 'human', itemId: string): void {
    const key = `${sessionId}:${role}`;
    let items = this.dispatched.get(key);
    if (!items) { items = new Set(); this.dispatched.set(key, items); }
    if (items.has(itemId)) return;
    items.add(itemId);
    if (items.size > MAX_DISPATCHED_ITEMS) items.delete(items.values().next().value as string);
  }

  private wasDispatched(sessionId: string, role: 'guest' | 'human', itemId: string): boolean {
    return this.dispatched.get(`${sessionId}:${role}`)?.has(itemId) === true;
  }

  private forgetSession(sessionId: string): void {
    const scheduled = this.snapshotTimers.get(sessionId);
    if (scheduled) { scheduled.cancel(); this.snapshotTimers.delete(sessionId); }
    this.snapshotPacing.delete(sessionId);
    this.dispatched.delete(`${sessionId}:guest`);
    this.dispatched.delete(`${sessionId}:human`);
    for (const key of [...this.backlogMarks.keys()]) if (key.startsWith(`${sessionId}:`)) this.backlogMarks.delete(key);
  }

  /** Records dropped generated audio as a closed gap marker, at most once per 5 s per recipient. */
  private recordBacklog(sessionId: string, recipient: 'guest' | 'human'): void {
    const key = `${sessionId}:${recipient}`;
    const now = Date.now();
    if (now - (this.backlogMarks.get(key) ?? 0) < 5_000) return;
    this.backlogMarks.set(key, now);
    if (this.backlogMarks.size > 1_000) this.backlogMarks.clear();
    if (!this.controller.isActive(sessionId)) return;
    const gap = this.controller.store.openGap(sessionId, `Playback backlog for ${recipient}; generated audio was dropped.`, undefined, { noisy: true });
    this.controller.store.closeGaps(sessionId, g => g.id === gap.id);
  }

  /** Scoped stops reach only the affected recipient(s) plus operators. */
  stopped(sessionId: string, modeEpoch: number, recipients?: ('guest' | 'human')[]): void {
    for (const client of this.clientsFor(sessionId)) {
      const role = client.role!;
      if (recipients && role !== 'operator' && !recipients.includes(role)) continue;
      this.send(client, { type: 'stopped', modeEpoch });
    }
  }

  /** Live case draft updates: strictly sanitized for guests, full staff details for human/operator. */
  caseDraft(sessionId: string, draft: CaseDraftSnapshot): void {
    let guestPayload: string | undefined;
    let staffPayload: string | undefined;
    for (const client of this.clientsFor(sessionId)) {
      if (client.role === 'guest') {
        guestPayload ??= JSON.stringify({ type: 'case_draft', draft: sanitizeDraftForGuest(draft) } satisfies ServerEvent);
        this.sendRaw(client, guestPayload);
      } else {
        staffPayload ??= JSON.stringify({ type: 'case_draft', draft } satisfies ServerEvent);
        this.sendRaw(client, staffPayload);
      }
    }
  }

  /** Strictly guest-visible ticket status updates broadcast to all ready participants of a session. */
  ticketStatus(sessionId: string, tickets: GuestTicketStatusView[]): void {
    const payload = JSON.stringify({ type: 'ticket_status', tickets } satisfies ServerEvent);
    for (const client of this.clientsFor(sessionId)) {
      this.sendRaw(client, payload);
    }
  }

  /**
   * Real-time AI execution trace steps.
   * CRITICAL SECURITY INVARIANT: ONLY forward to `operator` or `human` sockets — NEVER to `guest` sockets.
   */
  trace(sessionId: string, step: ExecutionTraceStep): void {
    let payload: string | undefined;
    for (const client of this.clientsFor(sessionId)) {
      if (client.role !== 'operator' && client.role !== 'human') continue;
      payload ??= JSON.stringify({ type: 'trace', step } satisfies ServerEvent);
      this.sendRaw(client, payload);
    }
  }

  // ---- lifecycle --------------------------------------------------------------------------

  private ping(): void {
    // Budget entries recreated by connect-time snapshots of ended/purged sessions expire here.
    const now = this.pacing.now();
    for (const [sessionId, pacing] of [...this.snapshotPacing]) {
      if (pacing.budgetAt <= now && !this.snapshotTimers.has(sessionId) && !this.controller.isActive(sessionId)) this.snapshotPacing.delete(sessionId);
    }
    for (const client of [...this.clients]) {
      if (!client.alive) { client.ws.terminate(); this.onClose(client); continue; }
      client.alive = false;
      try { client.ws.ping(); } catch { /* closed */ }
    }
  }

  connectedCount(): number { return this.clients.size; }

  /** Deterministic shutdown of every socket and timer. */
  shutdown(): void {
    clearInterval(this.heartbeat);
    for (const scheduled of this.snapshotTimers.values()) scheduled.cancel();
    this.snapshotTimers.clear();
    this.snapshotPacing.clear();
    this.dispatched.clear();
    this.backlogMarks.clear();
    this.unsubscribe();
    for (const c of [...this.clients]) this.closeClient(c, 1001, 'server shutdown');
    this.wss.close();
  }

  private closeClient(client: Client, code: number, reason: string): void {
    if (client.state === 'closed') return;
    const hadPresence = this.holdsPresence(client);
    client.state = 'closed';
    if (client.authTimer) { clearTimeout(client.authTimer); client.authTimer = null; }
    this.clients.delete(client);
    try { client.ws.close(code, reason); } catch { client.ws.terminate(); }
    if (hadPresence) this.departed(client);
  }
}
