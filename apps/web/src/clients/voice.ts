import type { Language, SessionCreated, SessionSnapshot, TranscriptItem } from '@arbio-station/voice-contracts';
import type { MicrophoneState } from '../../../voice/apps/web/src/lib/sessionReducer';
// Vibbodh's browser runtime, reused as is (apps/web owns these files).
import { ArbioStationSocketClient } from '../../../voice/apps/web/src/lib/wsClient';
import { MicrophoneCapture } from '../../../voice/apps/web/src/media/microphoneCapture';
import { uint8ArrayToBase64 } from '../../../voice/apps/web/src/media/pcm';
import { PlaybackController } from '../../../voice/apps/web/src/media/playback';
import { getAuth } from '../auth/session';
import type { Locale } from '../domain/types';
import { t } from '../i18n/i18n';
import { getGuestToken } from './api/guestToken';
import { MockVoiceClient } from './mock/voice';
import type { UploadRef } from './types';

export type ChatMessage = {
  id: string;
  from: 'guest' | 'station' | 'human' | 'system';
  author?: string;
  text: string;
  at: string;
  photo?: UploadRef;
  final: boolean;
};
export type VoiceNotice = 'micDenied' | 'voiceLost' | 'centralUnavailable';
export type VoiceStatus = 'idle' | 'connecting' | 'listening' | 'muted' | 'failed';

export interface StartVoiceOptions {
  locale: Locale;
  unitId: string;
  reservationId?: string | undefined;
  token?: string | undefined;
  language?: Locale | undefined;
  conversationId?: string | undefined;
}

export interface VoiceClient {
  start(opts: StartVoiceOptions): Promise<void>;
  stop(): Promise<void>;
  /** Sends a typed guest turn. Not echoed: the screen shows typed text itself, at once. Spoken turns arrive via onMessage. */
  sendText(text: string): void;
  /** Language for later turns (the UI locale changed mid-session). */
  setLanguage(locale: Locale): void;
  startTalking(): void | Promise<boolean>;
  stopTalking(): void;
  onMessage(cb: (m: ChatMessage) => void): () => void;
  readonly live: boolean;
  /** False when Station cannot accept turns; absent on older/demo clients. */
  readonly available?: boolean;
  /** Real sessions only: the link a teammate opens to join as the human ("Lena"). */
  readonly humanLink?: string;
  /** Central conversation ID attached by the voice server, when returned on session creation. */
  readonly conversationId?: string;
}

export interface ConnectLiveStationOptions {
  token?: string | undefined;
  language: Locale;
  conversationId?: string | undefined;
  reservationId?: string | undefined;
  unitId?: string | undefined;
  onStatusChange?: ((status: VoiceStatus) => void) | undefined;
  onMessage?: ((message: ChatMessage) => void) | undefined;
  onNotice?: ((notice: VoiceNotice) => void) | undefined;
  onConversationId?: ((conversationId: string) => void) | undefined;
}

export interface LiveStationSession {
  readonly status: VoiceStatus;
  readonly client: VoiceClient;
  readonly conversationId: string | undefined;
  startTalking(): Promise<boolean>;
  stopTalking(): void;
  setLanguage(locale: Locale): void;
  sendText(text: string): void;
  stop(): Promise<void>;
}

const toLanguage = (l: Locale): Language => l;
const demoRequested = (): boolean => {
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('demo') === '1') return true;
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem('guest.demo') === '1';
  } catch {
    return false;
  }
};
const READY_TIMEOUT_MS = 5000;
const LOST_AFTER_MS = 8000; // reconnecting longer than this = live voice is gone
// 80 ms of 16 kHz PCM16 silence. Gemini's VAD ends a turn after 700 ms of silence, so a released
// push-to-talk button pads with ~1 s of it.
const SILENCE = new Uint8Array(2560);
const SILENCE_FRAMES = 12;

/**
 * Only fatal session/authentication server errors end the session.
 * Benign or transitional errors (`invalid_playback` after barge-in stop, `stale_epoch`, `muted`,
 * `stale_sequence`, `not_in_conversation`, `rate_limited`, etc.) must NEVER kill live voice.
 */
const FATAL_SERVER_ERRORS = new Set(['unauthorized', 'auth_timeout', 'session_ended']);

function resolveGuestToken(opts: { token?: string | undefined; reservationId?: string | undefined }): string | null {
  if (opts.token) return opts.token;
  const auth = getAuth();
  if (auth.token) return auth.token;
  if (auth.problem === 'missing' && opts.reservationId) return getGuestToken(opts.reservationId);
  return null;
}

/** Gemini voice through Vibbodh's server (POST /api/sessions + WebSocket on /api). */
class RealVoiceClient implements VoiceClient {
  readonly live = true;
  humanLink?: string;
  conversationId?: string;
  constructor(private readonly notice: (n: VoiceNotice) => void) {}
  private ready = false;
  private closing = false;
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  private micState: MicrophoneState = 'idle';
  private micDeniedNotified = false;
  private listeners = new Set<(m: ChatMessage) => void>();
  private sent = new Map<string, string>(); // transcript item id → last emitted text
  private socket: ArbioStationSocketClient | null = null;
  private mic: MicrophoneCapture | null = null;
  private playback = new PlaybackController({
    onState: () => {},
    onAcknowledgement: (itemId, delivery) => this.socket?.send({ type: 'playback', itemId, delivery }),
  });
  private modeEpoch = 0;
  private sequence = 0;
  private language: Language = 'en';
  private audioConfigured = false;

  async start({ locale, language, unitId, reservationId, token, conversationId }: StartVoiceOptions): Promise<void> {
    this.language = toLanguage(language ?? locale);
    const guestToken = resolveGuestToken({ token, reservationId });
    const body = {
      language: this.language,
      humanLanguage: 'de' as const,
      transport: 'local' as const,
      ...(guestToken ? { guestToken } : {}),
    };
    const extra = {
      ...(unitId ? { unitId } : {}),
      ...(conversationId ? { conversationId } : {}),
    };
    let res = Object.keys(extra).length > 0 ? await post({ ...body, ...extra }) : await post(body);
    if (res.status === 400 && conversationId && unitId) {
      res = await post({ ...body, conversationId });
    }
    if (res.status === 400 && Object.keys(extra).length > 0) {
      res = await post(body);
    }
    if (!res.ok) throw new Error(`session ${res.status}`);
    const created = (await res.json()) as SessionCreated & { conversationId?: unknown };
    if (typeof created.conversationId === 'string' && created.conversationId) {
      this.conversationId = created.conversationId;
    } else if (conversationId) {
      this.conversationId = conversationId;
    }
    this.audioConfigured = !!created.session.providers?.some((p) => p.id === 'gemini-voice' && p.configured);
    // A verified guest can still type into the central conversation without an audio provider.
    // Unauthenticated transport demos may use their explicitly scripted fallback.
    if (!guestToken && !this.audioConfigured) throw new Error('provider keys missing');
    this.humanLink = created.links?.human ? new URL(created.links.human, location.origin).href : undefined;
    this.applySnapshot(created.session);

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket timeout')), READY_TIMEOUT_MS);
      this.socket = new ArbioStationSocketClient(
        { url: `${proto}//${location.host}/api/sessions/${encodeURIComponent(created.session.id)}/socket`, token: created.tokens.guest },
        {
          onEvent: (e) => {
            if (e.type === 'ready') {
              clearTimeout(timer);
              this.sequence = 0; // Each authenticated socket generation resets audio sequence on the server.
              this.ready = true;
              resolve();
            } else if (e.type === 'snapshot') {
              this.applySnapshot(e.session);
            } else if (e.type === 'audio' && e.recipient === 'guest') {
              this.playback.enqueue(e);
            } else if (e.type === 'stopped') {
              // BUG-30A: Server-initiated stop (e.g. guest barge-in) already cleared server playback.
              // Stop local playback WITHOUT sending `playback` acknowledgements (`acknowledge = false`),
              // avoiding `invalid_playback` errors that previously tore down the voice session.
              if (typeof this.playback.stopAll === 'function') {
                this.playback.stopAll(false);
              } else {
                this.playback.cancelEpoch(e.modeEpoch);
              }
            } else if (e.type === 'error') {
              console.warn('[station]', e.code, e.message);
              if (FATAL_SERVER_ERRORS.has(e.code)) this.lost();
            }
          },
          onState: (state) => this.onSocketState(state),
          onError: (err) => {
            console.warn('[station]', err.code, err.message);
            if (err.code !== 'socket-authorization' && err.code !== 'socket-replaced') return;
            clearTimeout(timer);
            reject(new Error(err.code));
            this.lost();
          },
        },
      );
      this.socket.connect();
    }).catch(async (e) => {
      this.socket?.close();
      this.socket = null;
      throw e;
    });
  }

  async stop(): Promise<void> {
    this.closing = true;
    if (this.lostTimer) clearTimeout(this.lostTimer);
    this.lostTimer = null;
    this.socket?.close();
    this.socket = null;
    await Promise.allSettled([this.mic?.stop(), this.playback.dispose()]);
    this.mic = null;
  }

  sendText(text: string): void {
    if (!this.ready || this.closing) return;
    void this.playback.unlock(); // inside the user's gesture, so autoplay allows the reply
    if (!this.socket?.send({ type: 'text', text, language: this.language })) this.lost();
  }

  setLanguage(locale: Locale): void {
    this.language = toLanguage(locale);
  }

  async startTalking(): Promise<boolean> {
    if (!this.ready || this.closing) return false;
    if (!this.audioConfigured) {
      this.lost();
      return false;
    }
    void this.playback.unlock();
    this.micDeniedNotified = false;
    this.mic ??= new MicrophoneCapture({
      onFrame: (f) => this.sendPcm(f.pcm),
      onActivity: () => {},
      onState: (state) => {
        this.micState = state;
        if ((state === 'denied' || state === 'unavailable') && !this.micDeniedNotified) {
          this.micDeniedNotified = true;
          this.notice('micDenied');
        }
      },
      onError: (err) => console.warn('[station] mic', err.code, err.message),
    });
    this.mic.setMuted(false);
    try {
      await this.mic.start();
    } catch {
      if (!this.micDeniedNotified && !this.closing) {
        this.micDeniedNotified = true;
        this.notice('micDenied');
      }
      return false;
    }
    if (this.closing || this.micState === 'denied' || this.micState === 'unavailable') {
      return false;
    }
    return true;
  }

  stopTalking(): void {
    this.mic?.setMuted(true);
    if (this.micState !== 'muted' && this.micState !== 'capturing') return; // no live mic: nothing to end
    for (let i = 0; i < SILENCE_FRAMES; i++) this.sendPcm(SILENCE);
  }

  onMessage(cb: (m: ChatMessage) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** After ready: closed by the server (4410), or reconnecting for over 8 s, means live voice is gone. */
  private onSocketState(state: string): void {
    if (!this.ready || this.closing) return;
    if (state === 'connected') {
      if (this.lostTimer) clearTimeout(this.lostTimer);
      this.lostTimer = null;
      return;
    }
    if (state === 'closed') {
      this.lost();
      return;
    }
    this.lostTimer ??= setTimeout(() => this.lost(), LOST_AFTER_MS);
  }

  private lost(): void {
    if (!this.ready || this.closing) return;
    this.closing = true;
    if (this.lostTimer) {
      clearTimeout(this.lostTimer);
      this.lostTimer = null;
    }
    this.notice('voiceLost');
  }

  private sendPcm(pcm: Uint8Array): void {
    if (!this.ready || this.closing || !this.socket) return;
    // BUG-30B: Do NOT call this.lost() on a single dropped 80ms PCM chunk while the socket is
    // momentarily reconnecting inside its 8s window. Permanent disconnects are handled by onSocketState.
    this.socket.send({
      type: 'audio',
      pcm: uint8ArrayToBase64(pcm),
      sampleRate: 16000,
      sequence: ++this.sequence,
      modeEpoch: this.modeEpoch,
    });
  }

  private applySnapshot(s: SessionSnapshot): void {
    this.modeEpoch = s.modeEpoch;
    this.playback.setModeEpoch(s.modeEpoch);
    const superseded = new Set(s.transcript.map((i) => i.supersedes).filter(Boolean));
    for (const item of s.transcript) {
      if (superseded.has(item.id)) continue;
      if (item.provider === 'typed' && item.role === 'guest') continue; // the screen already showed it
      const m = toChatMessage(item, s.mode);
      if (!m || this.sent.get(m.id) === m.text + m.final) continue;
      this.sent.set(m.id, m.text + m.final);
      for (const cb of this.listeners) cb(m);
    }
  }
}

const post = (body: object) =>
  fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    signal: AbortSignal.timeout(READY_TIMEOUT_MS),
  });

/** Guest-visible transcript only: never items addressed to the human/operator, never the human's untranslated original. */
export function toChatMessage(item: TranscriptItem, mode: SessionSnapshot['mode']): ChatMessage | null {
  if (item.recipient && item.recipient !== 'guest') return null;
  const base = { id: item.id, text: item.text, at: item.timestamp, final: item.final };
  if (item.role === 'system' || item.kind === 'notice') return { ...base, from: 'system' };
  if (item.role === 'arbio-station') return { ...base, from: 'station', author: t('station.author.ai') || t('station.author.station') };
  if (item.role === 'guest' && item.kind === 'original') return { ...base, from: 'guest' };
  if (item.role === 'human' && (item.kind === 'translation' || mode !== 'translated'))
    return { ...base, from: 'human', author: t('station.author.team') };
  return null;
}

/**
 * Verified guest turns always use the central conversation, including typed-only sessions.
 * An outage produces an explicit system notice; only unauthenticated demos may use scripts.
 * Never throws from start, so the screen can flush its queued text into the same honest state.
 */
export function createVoiceClient(onNotice: (n: VoiceNotice) => void = () => {}): VoiceClient {
  const subs: [(m: ChatMessage) => void, () => void][] = [];
  let stopped = false; // a screen can unmount while start() is still connecting
  let opts: StartVoiceOptions | null = null;
  let language: Locale | null = null;
  let guestLinked = false;
  let demoMode = false;
  let unavailable = false;
  let noticeId = 0;
  const reportUnavailable = () => {
    if (stopped) return;
    const lines: Record<Locale, string> = {
      en: "Station is unavailable. New messages are not being sent to the team. Please retry, use Report a problem, or call us if it's urgent.",
      de: 'Station ist nicht erreichbar. Neue Nachrichten werden nicht an das Team gesendet. Bitte versuchen Sie es erneut, nutzen Sie „Problem melden“ oder rufen Sie uns in dringenden Fällen an.',
      it: 'Station non è disponibile. I nuovi messaggi non vengono inviati al team. Riprova, usa «Segnala un problema» oppure chiamaci se è urgente.',
      fr: "Station est indisponible. Les nouveaux messages ne sont pas envoyés à l'équipe. Réessayez, utilisez « Signaler un problème » ou appelez-nous en cas d'urgence.",
    };
    const message: ChatMessage = {
      id: `station-unavailable-${++noticeId}`,
      from: 'system',
      text: lines[language ?? opts?.language ?? opts?.locale ?? 'en'],
      at: new Date().toISOString(),
      final: true,
    };
    for (const [cb] of subs) cb(message);
  };
  const failUnavailable = () => {
    if (unavailable || stopped) return;
    unavailable = true;
    void inner.stop().catch(() => {});
    onNotice('centralUnavailable');
    reportUnavailable();
  };
  const swapToMock = async () => {
    if (!demoMode || guestLinked) {
      failUnavailable();
      return;
    }
    await inner.stop().catch(() => {});
    if (stopped) return;
    for (const [, off] of subs) off();
    inner = new MockVoiceClient();
    for (const s of subs) s[1] = inner.onMessage(s[0]);
    await inner.start({ ...opts!, locale: language ?? opts!.language ?? opts!.locale });
  };
  let inner: VoiceClient = new RealVoiceClient((n) => {
    if (n === 'voiceLost' && !demoMode) {
      failUnavailable();
      return;
    }
    onNotice(n);
    if (n === 'voiceLost') void swapToMock();
  });
  return {
    get live() {
      return !unavailable && inner.live;
    },
    get available() {
      return !unavailable;
    },
    get humanLink() {
      return inner.humanLink;
    },
    get conversationId() {
      return inner.conversationId;
    },
    async start(o) {
      opts = o;
      guestLinked = !!resolveGuestToken(o);
      demoMode = !guestLinked && demoRequested();
      if (!guestLinked && !demoMode) {
        failUnavailable();
        return;
      }
      try {
        await inner.start(o);
        if (stopped) await inner.stop();
      } catch (e) {
        if (!demoMode) {
          failUnavailable();
          return;
        }
        if (!stopped) console.info('[station] voice server unavailable, using demo voice:', (e as Error).message);
        if (inner.live) await swapToMock(); // a socket-authorization failure may already have swapped
      }
    },
    stop() {
      stopped = true;
      return inner.stop();
    },
    sendText: (text) => {
      if (unavailable) reportUnavailable();
      else if (!stopped) inner.sendText(text);
    },
    setLanguage(l) {
      language = l;
      inner.setLanguage(l);
    },
    async startTalking() {
      if (unavailable) {
        reportUnavailable();
        return false;
      }
      if (stopped) return false;
      const result = await inner.startTalking();
      return result === undefined ? true : result;
    },
    stopTalking: () => inner.stopTalking(),
    onMessage(cb) {
      const entry: [(m: ChatMessage) => void, () => void] = [cb, inner.onMessage(cb)];
      subs.push(entry);
      return () => {
        entry[1]();
        const idx = subs.indexOf(entry);
        if (idx >= 0) subs.splice(idx, 1);
      };
    },
  };
}

/**
 * Connects Station's tap-to-talk voice session and acquires the microphone before reporting `'listening'`.
 * Emits `'connecting'` first; only transitions to `'listening'` after `capture.start()` (`getUserMedia`)
 * resolves, surfacing `'failed'` cleanly if session setup or microphone permission fails.
 */
export async function connectLiveStation(options: ConnectLiveStationOptions): Promise<LiveStationSession> {
  let currentStatus: VoiceStatus = 'connecting';
  let closed = false;

  const setStatus = (next: VoiceStatus) => {
    if (closed && next !== 'idle' && next !== 'failed') return;
    if (currentStatus === next) return;
    currentStatus = next;
    options.onStatusChange?.(next);
  };

  options.onStatusChange?.('connecting');

  const client = createVoiceClient((notice) => {
    if (closed) return;
    setStatus('failed');
    options.onNotice?.(notice);
  });

  const offMessage = options.onMessage ? client.onMessage(options.onMessage) : () => {};

  await client.start({
    locale: options.language,
    language: options.language,
    unitId: options.unitId ?? '',
    reservationId: options.reservationId,
    token: options.token,
    conversationId: options.conversationId,
  });

  if (closed) {
    offMessage();
    await client.stop();
    return {
      get status() {
        return currentStatus;
      },
      client,
      get conversationId() {
        return client.conversationId;
      },
      startTalking: async () => false,
      stopTalking: () => {},
      setLanguage: () => {},
      sendText: () => {},
      stop: async () => {},
    };
  }

  if (client.conversationId) {
    options.onConversationId?.(client.conversationId);
  }

  const isAvailable = (): boolean => client.available !== false;

  if (!isAvailable()) {
    setStatus('failed');
  } else {
    // BUG-30C: Wait for getUserMedia / MicrophoneCapture.start() to resolve before setting 'listening'.
    const started = await client.startTalking();
    if (!closed) {
      setStatus(started && isAvailable() ? 'listening' : 'failed');
    }
  }

  return {
    get status() {
      return currentStatus;
    },
    client,
    get conversationId() {
      return client.conversationId;
    },
    async startTalking() {
      if (closed || !isAvailable()) return false;
      setStatus('connecting');
      const ok = await client.startTalking();
      if (!closed) {
        setStatus(ok && isAvailable() ? 'listening' : 'failed');
      }
      return ok === true;
    },
    stopTalking() {
      if (closed) return;
      client.stopTalking();
      if (currentStatus === 'listening') setStatus('muted');
    },
    setLanguage(locale: Locale) {
      client.setLanguage(locale);
    },
    sendText(text: string) {
      client.sendText(text);
    },
    async stop() {
      if (closed) return;
      closed = true;
      offMessage();
      await client.stop();
    },
  };
}
