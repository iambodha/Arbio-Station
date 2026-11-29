import { randomBytes } from 'node:crypto';
import { resolveCanonicalUnitId, resolveUnitIdFromGuestStay } from '../../../../packages/context/src/units.js';
import { redactCodes } from '../arbio/codeGuard.js';
import {
  type CentralApi,
  CentralError,
  type ConversationFrame,
  type OpenedConversation,
  type SubmitTurnBody,
  type TurnAck,
} from './client.js';

/**
 * Voice as a pure interface (W4, S2 contract): every FINAL guest turn goes to the central
 * conversations API as raw text; Station's answer is spoken only from what the API returns.
 *
 * - "received"/"passed on" is never said by voice itself: only the 202 TurnAck's acknowledgement
 *   (written centrally, after the turn was durably stored and processed) is relayed.
 * - A failed call is retried with the SAME turn id (Idempotency-Key "<turnId>:<revision>"), and
 *   the guest hears an explicit pending line, then a degraded line if it never gets through.
 * - Later confirmed updates (approval needed, handoff) come from the conversation SSE stream.
 * - Every line passes the code guard before it reaches the model, the transcript or a log.
 */

/** Where Station's lines go (voice: relayed through the live model; otherwise a chat line). */
export interface StationSpeaker {
  say(sessionId: string, text: string): void;
}

export interface CentralRelayOptions {
  readonly api: CentralApi;
  readonly speaker: StationSpeaker;
  readonly warn?: (message: string) => void;
  /** Backoff between retries of one turn (the same turn id each time). */
  readonly retryDelaysMs?: readonly number[];
  readonly reconnectDelayMs?: number;
  readonly newTurnId?: () => string;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface GuestTurnInput {
  readonly text: string;
  readonly language: string;
  /** e.g. typed, gradium-stt, gemini-live (ASR provenance; never interpreted here). */
  readonly provider?: string;
  readonly epoch?: number;
}

/** An explicit, button-driven signal about a NAMED case (M-3: voice carries the ids). */
export interface GuestSignalInput {
  readonly kind: 'confirm_fixed' | 'still_broken' | 'request_human';
  readonly caseId: string;
  readonly problemId: string | null;
  readonly text: string;
  readonly language: string;
}

export type AttachResult =
  | {
      readonly status: 'linked';
      readonly conversationId: string;
      readonly unitId: string | null;
      readonly reservationId: string | null;
    }
  | { readonly status: 'rejected' }
  | { readonly status: 'unavailable' };

export interface ResolvedCentralScope {
  readonly verification: 'verified' | 'unverified' | 'staff' | null;
  readonly unitId: string | null;
  readonly reservationId: string | null;
}

interface Link {
  readonly sessionId: string;
  readonly guestToken: string;
  readonly conversationId: string;
  readonly unitId: string | null;
  readonly reservationId: string | null;
  scope: ResolvedCentralScope;
  stayCache: Record<string, unknown> | null | undefined;
  language: string;
  cursor: string;
  readonly stream: AbortController;
  queue: Promise<void>;
  /** Case/problem ids Station linked to this conversation (for status and signals). */
  readonly caseIds: Set<string>;
  ended: boolean;
  readonly pendingTurns: Map<string, ConversationFrame[]>;
  readonly ackTextByTurn: Map<string, string>;
  readonly ackTextByRun: Map<string, string>;
  readonly seenFrameIds: Set<string>;
  readonly seenAssistantTurnIds: Set<string>;
  lastSpokenNorm: string | null;
}

function normalizeSpokenLine(text: string): string {
  return redactCodes(text).replace(/\s+/g, ' ').trim().toLowerCase();
}

const LINES: Readonly<Record<string, { pending: string; degraded: string }>> = {
  en: {
    pending: "I'm having trouble reaching the team right now. I'm still trying, so it's not passed on yet.",
    degraded:
      "I still couldn't reach the team. Please use Report a problem in the app, or call us if it's urgent.",
  },
  de: {
    pending:
      'Ich erreiche das Team gerade nicht. Ich versuche es weiter, Ihre Nachricht ist also noch nicht weitergegeben.',
    degraded:
      'Ich konnte das Team weiterhin nicht erreichen. Bitte nutzen Sie „Problem melden“ in der App oder rufen Sie uns an, wenn es dringend ist.',
  },
  fr: {
    pending:
      "Je n'arrive pas à joindre l'équipe pour le moment. Je réessaie : votre message n'est donc pas encore transmis.",
    degraded:
      "Je n'ai toujours pas pu joindre l'équipe. Utilisez « Signaler un problème » dans l'application, ou appelez-nous si c'est urgent.",
  },
  it: {
    pending:
      'Non riesco a raggiungere il team in questo momento. Sto riprovando, quindi il messaggio non è ancora stato inoltrato.',
    degraded:
      "Non sono ancora riuscito a raggiungere il team. Usa «Segnala un problema» nell'app, oppure chiamaci se è urgente.",
  },
};

export const relayLine = (kind: 'pending' | 'degraded', language: string): string => {
  const base = language.toLowerCase().split('-')[0] ?? 'en';
  return (LINES[base] ?? LINES.en!)[kind];
};

const DEFAULT_RETRY_DELAYS_MS = [1_000, 3_000, 7_000, 15_000, 30_000] as const;

export class CentralRelay {
  readonly #api: CentralApi;
  readonly #speaker: StationSpeaker;
  readonly #warn: (message: string) => void;
  readonly #delays: readonly number[];
  readonly #reconnectMs: number;
  readonly #newTurnId: () => string;
  readonly #now: () => Date;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #links = new Map<string, Link>();

  constructor(options: CentralRelayOptions) {
    this.#api = options.api;
    this.#speaker = options.speaker;
    this.#warn = options.warn ?? (() => undefined);
    this.#delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.#reconnectMs = options.reconnectDelayMs ?? 2_000;
    this.#newTurnId = options.newTurnId ?? (() => `trn_${randomBytes(12).toString('hex')}`);
    this.#now = options.now ?? (() => new Date());
    this.#sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()));
  }

  /**
   * Opens (or re-attaches to) the central conversation for a voice session with the guest's token.
   * `rejected`: the API refused the credential or returned an unverified caller (the session must
   * not continue as that guest); `unavailable`: the API could not be reached.
   */
  async attach(
    sessionId: string,
    guestToken: string,
    options: {
      readonly language: string;
      readonly channel?: 'voice' | 'web_chat';
      readonly conversationId?: string;
    },
  ): Promise<AttachResult> {
    const existingLink = this.#links.get(sessionId);
    if (existingLink) {
      return {
        status: 'linked',
        conversationId: existingLink.conversationId,
        unitId: existingLink.unitId,
        reservationId: existingLink.reservationId,
      };
    }
    try {
      let opened: OpenedConversation | null = null;
      if (options.conversationId && this.#api.getConversation) {
        try {
          const existingConv = await this.#api.getConversation(guestToken, options.conversationId);
          if (existingConv.status !== 'ended') {
            opened = existingConv;
          }
        } catch (error) {
          if (error instanceof CentralError && (error.status === 401 || error.status === 403)) {
            throw error;
          }
          if (!(error instanceof CentralError && (error.status === 404 || error.status === 409))) {
            throw error;
          }
        }
      }
      if (!opened) {
        opened = await this.#api.openConversation(guestToken, {
          channel: options.channel ?? 'voice',
          confirmBeforeCase: true,
          language: options.language,
          provider: { name: 'arbio_voice', sessionRef: sessionId },
        });
      }

      let verification: ResolvedCentralScope['verification'] =
        opened.verification ?? opened.scope?.verification ?? null;
      if (verification === 'unverified') {
        await this.#api.endConversation(guestToken, opened.conversationId, 'unverified_caller').catch(() => undefined);
        return { status: 'rejected' };
      }

      const rawUnit = opened.unitId ?? opened.scope?.unitId;
      const rawReservation = opened.reservationId ?? opened.scope?.reservationId;
      let unitId =
        typeof rawUnit === 'string' && rawUnit.trim()
          ? resolveCanonicalUnitId(rawUnit.trim())
          : null;
      let reservationId =
        typeof rawReservation === 'string' && rawReservation.trim()
          ? rawReservation.trim()
          : null;
      let stayCache: Record<string, unknown> | null | undefined = undefined;

      if (!unitId && this.#api.getGuestStay) {
        try {
          stayCache = await this.#api.getGuestStay(guestToken);
          const stayUnit = resolveUnitIdFromGuestStay(stayCache);
          if (stayUnit) unitId = resolveCanonicalUnitId(stayUnit);
          if (
            !reservationId &&
            typeof stayCache?.['reservationId'] === 'string' &&
            stayCache['reservationId'].trim()
          ) {
            reservationId = stayCache['reservationId'].trim();
          }
          if (!verification && stayCache) verification = 'verified';
        } catch {
          stayCache = null;
        }
      }

      const link: Link = {
        sessionId,
        guestToken,
        conversationId: opened.conversationId,
        unitId,
        reservationId,
        scope: { verification, unitId, reservationId },
        stayCache,
        language: options.language,
        cursor: opened.cursor,
        stream: new AbortController(),
        queue: Promise.resolve(),
        caseIds: new Set(),
        ended: false,
        pendingTurns: new Map(),
        ackTextByTurn: new Map(),
        ackTextByRun: new Map(),
        seenFrameIds: new Set(),
        seenAssistantTurnIds: new Set(),
        lastSpokenNorm: null,
      };
      this.#links.set(sessionId, link);
      void this.#follow(link);
      return {
        status: 'linked',
        conversationId: opened.conversationId,
        unitId,
        reservationId,
      };
    } catch (error) {
      if (error instanceof CentralError && (error.status === 401 || error.status === 403)) return { status: 'rejected' };
      this.#warn(`central conversation not opened (${error instanceof CentralError ? error.type : 'error'})`);
      return { status: 'unavailable' };
    }
  }

  linked(sessionId: string): boolean {
    return this.#links.has(sessionId);
  }

  /** Authoritative reservation/unit scope resolved from the guest's central credential. */
  scopeOf(sessionId: string): ResolvedCentralScope | null {
    return this.#links.get(sessionId)?.scope ?? null;
  }

  /** Fetches (and caches per session) guest-safe stay metadata from `/v1/guest/stay` when available. */
  async stayOf(sessionId: string): Promise<Record<string, unknown> | null> {
    const link = this.#links.get(sessionId);
    if (!link || link.ended) return null;
    if (link.stayCache !== undefined) return link.stayCache;
    if (!this.#api.getGuestStay) {
      link.stayCache = null;
      return null;
    }
    try {
      link.stayCache = await this.#api.getGuestStay(link.guestToken);
      return link.stayCache;
    } catch {
      link.stayCache = null;
      return null;
    }
  }

  /** The central conversation id of a session (operator/staff linking; never shown to guests). */
  conversationOf(sessionId: string): string | null {
    return this.#links.get(sessionId)?.conversationId ?? null;
  }

  caseIdsOf(sessionId: string): string[] {
    return [...(this.#links.get(sessionId)?.caseIds ?? [])];
  }

  setLanguage(sessionId: string, language: string): void {
    const link = this.#links.get(sessionId);
    if (link) link.language = language;
  }

  /**
   * One final guest turn → the central API, in order per session. Resolves when the turn was
   * acknowledged (or finally given up on); never rejects.
   */
  guestTurn(sessionId: string, input: GuestTurnInput): Promise<void> {
    const link = this.#links.get(sessionId);
    const text = input.text.trim();
    if (!link || link.ended || !text) return Promise.resolve();
    const body: SubmitTurnBody = {
      schemaVersion: 1,
      turnId: this.#newTurnId(),
      revision: 1,
      speaker: 'guest',
      text: { original: text.slice(0, 8000), language: input.language },
      final: true,
      observedAt: this.#now().toISOString(),
      ...(input.provider ? { asr: { provider: input.provider.slice(0, 64) } } : {}),
      trace: { sessionId, ...(input.epoch !== undefined ? { epoch: input.epoch } : {}) },
    };
    link.pendingTurns.set(body.turnId, []);
    return this.#enqueue(link, () => this.#submit(link, body));
  }

  /** A structured signal about a named case (UI button), carrying its case/problem ids. */
  signal(sessionId: string, input: GuestSignalInput): Promise<void> {
    const link = this.#links.get(sessionId);
    if (!link || link.ended) return Promise.resolve();
    const body: SubmitTurnBody = {
      schemaVersion: 1,
      turnId: this.#newTurnId(),
      revision: 1,
      speaker: 'guest',
      text: { original: input.text.slice(0, 8000) || input.kind, language: input.language },
      final: true,
      observedAt: this.#now().toISOString(),
      signal: { kind: input.kind, caseId: input.caseId, problemId: input.problemId },
    };
    link.pendingTurns.set(body.turnId, []);
    return this.#enqueue(link, () => this.#submit(link, body));
  }

  async detach(sessionId: string, reason: 'caller_hung_up' | 'completed' | 'timeout' | 'error'): Promise<void> {
    const link = this.#links.get(sessionId);
    if (!link) return;
    this.#links.delete(sessionId);
    link.ended = true;
    link.stream.abort();
    await link.queue.catch(() => undefined);
    try {
      await this.#api.endConversation(link.guestToken, link.conversationId, reason);
    } catch {
      this.#warn('central conversation end not confirmed');
    }
  }

  /** Waits for every queued turn of every session (tests and shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.#links.values()].map(l => l.queue.catch(() => undefined)));
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.#links.keys()].map(id => this.detach(id, 'error')));
  }

  #enqueue(link: Link, task: () => Promise<void>): Promise<void> {
    const run = link.queue.then(task, task).catch(() => {
      this.#warn('central turn task failed');
    });
    link.queue = run;
    return run;
  }

  #say(link: Link, text: string): void {
    if (link.ended) return;
    const redacted = redactCodes(text);
    const norm = normalizeSpokenLine(redacted);
    if (!norm || link.lastSpokenNorm === norm) return;
    link.lastSpokenNorm = norm;
    try {
      this.#speaker.say(link.sessionId, redacted);
    } catch {
      this.#warn('station line not delivered');
    }
  }

  async #submit(link: Link, body: SubmitTurnBody): Promise<void> {
    link.lastSpokenNorm = null;
    let ack: TurnAck | null = null;
    let toldPending = false;
    for (let attempt = 0; ; attempt++) {
      if (link.ended) return;
      try {
        ack = await this.#api.submitTurn(link.guestToken, link.conversationId, body);
        if (ack.processing === 'failed') {
          ack = null;
          throw new CentralError(202, 'processing_failed', true);
        }
        break;
      } catch (error) {
        const retryable = error instanceof CentralError && error.retryable;
        if (!retryable || attempt >= this.#delays.length) {
          this.#warn(`central turn not accepted (${error instanceof CentralError ? `${error.status ?? 'network'} ${error.type}` : 'error'})`);
          link.pendingTurns.delete(body.turnId);
          // Honest: nothing was confirmed. 409 closed / 404 gone mean the session is over.
          if (!(error instanceof CentralError && (error.status === 409 || error.status === 404)))
            this.#say(link, relayLine('degraded', link.language));
          return;
        }
        if (!toldPending) {
          toldPending = true;
          this.#say(link, relayLine('pending', link.language));
        }
        await this.#sleep(this.#delays[attempt] ?? 30_000);
      }
    }
    for (const caseId of ack.caseIds) link.caseIds.add(caseId);
    if (ack.acknowledgement?.text) {
      const ackNorm = normalizeSpokenLine(ack.acknowledgement.text);
      if (ackNorm) {
        link.ackTextByTurn.set(body.turnId, ackNorm);
        if (ack.runId) link.ackTextByRun.set(ack.runId, ackNorm);
      }
      this.#say(link, ack.acknowledgement.text);
    }
    const held = link.pendingTurns.get(body.turnId) ?? [];
    link.pendingTurns.delete(body.turnId);
    for (const frame of held) this.#onFrame(link, frame);
  }

  /** Follows the conversation stream (with cursor replay) until the session ends. */
  async #follow(link: Link): Promise<void> {
    while (!link.ended) {
      try {
        link.cursor = await this.#api.streamEvents(
          link.guestToken,
          link.conversationId,
          link.cursor,
          frame => { link.cursor = frame.id; this.#onFrame(link, frame); },
          link.stream.signal,
        );
      } catch (error) {
        if (link.ended) return;
        if (error instanceof CentralError && (error.status === 401 || error.status === 403 || error.status === 404)) {
          this.#warn('central conversation stream refused; live updates stop');
          return;
        }
      }
      if (link.ended) return;
      await this.#sleep(this.#reconnectMs);
    }
  }

  #onFrame(link: Link, frame: ConversationFrame): void {
    const data = frame.data;
    const text = (key: string) => (typeof data[key] === 'string' ? (data[key] as string) : null);
    if (['response.final', 'handoff.required', 'run.failed'].includes(frame.type)) {
      const source = text('sourceTurnId') ?? text('turnId');
      const held = source ? link.pendingTurns.get(source) : undefined;
      if (held) { if (held.length < 100) held.push(frame); return; }
    }
    if (frame.id) {
      if (link.seenFrameIds.has(frame.id)) return;
      link.seenFrameIds.add(frame.id);
    }
    const alreadySpokenByAck = (line: string): boolean => {
      const norm = normalizeSpokenLine(line);
      if (!norm) return true;
      const sourceTurnId = text('sourceTurnId');
      if (sourceTurnId && link.ackTextByTurn.get(sourceTurnId) === norm) return true;
      const runId = text('runId');
      if (runId && link.ackTextByRun.get(runId) === norm) return true;
      return false;
    };
    switch (frame.type) {
      case 'case.linked':
        if (text('caseId')) link.caseIds.add(text('caseId')!);
        return;
      // Confirmed, guest-safe updates from asynchronous central work.
      case 'response.final': {
        const assistantTurnId = text('turnId');
        if (assistantTurnId) {
          if (link.seenAssistantTurnIds.has(assistantTurnId)) return;
          link.seenAssistantTurnIds.add(assistantTurnId);
        }
        const line = text('text');
        if (line && !alreadySpokenByAck(line)) this.#say(link, line);
        return;
      }
      case 'handoff.required': {
        const line = text('guestMessage');
        if (line && !alreadySpokenByAck(line)) this.#say(link, line);
        return;
      }
      case 'run.failed': {
        const line = text('guestMessage');
        if (line && !alreadySpokenByAck(line)) this.#say(link, line);
        return;
      }
      case 'conversation.ended':
        link.ended = true;
        link.stream.abort();
        return;
      default:
        return;
    }
  }
}
