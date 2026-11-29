import { getGuestToken } from './api/guestToken';
import type { MicrophoneState } from '../../../voice/apps/web/src/lib/sessionReducer';
import type { Language, SessionCreated, SessionSnapshot, TranscriptItem } from '@arbio-station/voice-contracts';
// Vibbodh's browser runtime, reused as is (apps/web owns these files).
import { ArbioStationSocketClient } from '../../../voice/apps/web/src/lib/wsClient';
import { MicrophoneCapture } from '../../../voice/apps/web/src/media/microphoneCapture';
import { PlaybackController } from '../../../voice/apps/web/src/media/playback';
import { uint8ArrayToBase64 } from '../../../voice/apps/web/src/media/pcm';
import type { Locale } from '../domain/types';
import { t } from '../i18n/i18n';
import { MockVoiceClient } from './mock/voice';
import type { UploadRef } from './types';

export type ChatMessage = { id: string; from: 'guest' | 'station' | 'human' | 'system'; author?: string; text: string; at: string; photo?: UploadRef; final: boolean };
export type VoiceNotice = 'micDenied' | 'voiceLost' | 'centralUnavailable';
export interface VoiceClient {
  start(opts: { locale: Locale; unitId: string; reservationId?: string }): Promise<void>;
  stop(): Promise<void>;
  /** Sends a typed guest turn. Not echoed: the screen shows typed text itself, at once. Spoken turns arrive via onMessage. */
  sendText(text: string): void;
  /** Language for later turns (the UI locale changed mid-session). */
  setLanguage(locale: Locale): void;
  startTalking(): void;
  stopTalking(): void;
  onMessage(cb: (m: ChatMessage) => void): () => void;
  readonly live: boolean;
  /** False when Station cannot accept turns; absent on older/demo clients. */
  readonly available?: boolean;
  /** Real sessions only: the link a teammate opens to join as the human ("Lena"). */
  readonly humanLink?: string;
}

const toLanguage = (l: Locale): Language => l;
const demoRequested = (): boolean => {
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('demo') === '1') return true;
  try { return typeof sessionStorage !== 'undefined' && sessionStorage.getItem('guest.demo') === '1'; } catch { return false; }
};
const READY_TIMEOUT_MS = 5000;
const LOST_AFTER_MS = 8000; // reconnecting longer than this = live voice is gone
// 80 ms of 16 kHz PCM16 silence. Gemini's VAD ends a turn after 700 ms of silence, so a released
// push-to-talk button pads with ~1 s of it. ponytail: fixed pad, use the server 'stop'/activityEnd when he exposes one.
const SILENCE = new Uint8Array(2560);
const SILENCE_FRAMES = 12;

/** Gemini voice through Vibbodh's server (POST /api/sessions + WebSocket on /api). */
class RealVoiceClient implements VoiceClient {
  readonly live = true;
  humanLink?: string;
  constructor(private readonly notice: (n: VoiceNotice) => void) {}
  private ready = false;
  private closing = false;
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  private micState: MicrophoneState = 'idle';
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

  async start({ locale, unitId, reservationId }: { locale: Locale; unitId: string; reservationId?: string }): Promise<void> {
    this.language = toLanguage(locale);
    // With a guest token the voice server verifies the guest against the case API and answers with
    // the guest token only (INTEGRATION.md §4.1); the token is never shown or logged here.
    const guestToken = reservationId ? getGuestToken(reservationId) : null;
    const body = { language: this.language, humanLanguage: 'de' as const, transport: 'local' as const, ...(guestToken ? { guestToken } : {}) };
    // His schema is strict today, so a body with unitId is a 400: retry without it. TODO(connect): Vibbodh accepts unitId.
    let res = await post({ ...body, unitId });
    if (res.status === 400) res = await post(body);
    if (!res.ok) throw new Error(`session ${res.status}`);
    const created = (await res.json()) as SessionCreated;
    // A verified guest can still type into the central conversation without an audio provider.
    // Unauthenticated transport demos may use their explicitly scripted fallback.
    if (!guestToken && !created.session.providers?.some(p => p.id === 'gemini-voice' && p.configured)) throw new Error('provider keys missing');
    this.humanLink = created.links.human ? new URL(created.links.human, location.origin).href : undefined; // carries the human token: Station shows it only with ?demo=1
    this.applySnapshot(created.session);

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket timeout')), READY_TIMEOUT_MS);
      this.socket = new ArbioStationSocketClient(
        { url: `${proto}//${location.host}/api/sessions/${encodeURIComponent(created.session.id)}/socket`, token: created.tokens.guest },
        {
          onEvent: e => {
            if (e.type === 'ready') { clearTimeout(timer); this.ready = true; resolve(); }
            else if (e.type === 'snapshot') this.applySnapshot(e.session);
            else if (e.type === 'audio' && e.recipient === 'guest') this.playback.enqueue(e);
            else if (e.type === 'stopped') this.playback.cancelEpoch(e.modeEpoch);
            else if (e.type === 'error') console.warn('[station]', e.code, e.message);
          },
          onState: state => this.onSocketState(state),
          onError: err => {
            console.warn('[station]', err.code, err.message);
            if (err.code !== 'socket-authorization' && err.code !== 'socket-replaced') return;
            clearTimeout(timer); reject(new Error(err.code));
            this.lost();
          },
        },
      );
      this.socket.connect();
    }).catch(async e => { this.socket?.close(); this.socket = null; throw e; });
  }

  async stop(): Promise<void> {
    this.closing = true;
    if (this.lostTimer) clearTimeout(this.lostTimer);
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

  setLanguage(locale: Locale): void { this.language = toLanguage(locale); }

  startTalking(): void {
    void this.playback.unlock();
    this.mic ??= new MicrophoneCapture({
      onFrame: f => this.sendPcm(f.pcm),
      onActivity: () => {},
      onState: state => {
        this.micState = state;
        if (state === 'denied' || state === 'unavailable') this.notice('micDenied');
      },
      onError: err => console.warn('[station] mic', err.code, err.message),
    });
    this.mic.setMuted(false);
    void this.mic.start().catch(() => {}); // MicrophoneCapture already reports denied/unavailable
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
    if (state === 'connected') { if (this.lostTimer) clearTimeout(this.lostTimer); this.lostTimer = null; return; }
    if (state === 'closed') { this.lost(); return; }
    this.lostTimer ??= setTimeout(() => this.lost(), LOST_AFTER_MS);
  }

  private lost(): void {
    if (!this.ready || this.closing) return;
    this.closing = true;
    this.notice('voiceLost');
  }

  private sendPcm(pcm: Uint8Array): void {
    this.socket?.send({ type: 'audio', pcm: uint8ArrayToBase64(pcm), sampleRate: 16000, sequence: ++this.sequence, modeEpoch: this.modeEpoch });
  }

  private applySnapshot(s: SessionSnapshot): void {
    this.modeEpoch = s.modeEpoch;
    this.playback.setModeEpoch(s.modeEpoch);
    const superseded = new Set(s.transcript.map(i => i.supersedes).filter(Boolean));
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
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin',
    signal: AbortSignal.timeout(READY_TIMEOUT_MS),
  });

/** Guest-visible transcript only: never items addressed to the human/operator, never the human's untranslated original. */
export function toChatMessage(item: TranscriptItem, mode: SessionSnapshot['mode']): ChatMessage | null {
  if (item.recipient && item.recipient !== 'guest') return null;
  const base = { id: item.id, text: item.text, at: item.timestamp, final: item.final };
  if (item.role === 'system' || item.kind === 'notice') return { ...base, from: 'system' };
  if (item.role === 'arbio-station') return { ...base, from: 'station', author: t('station.author.ai') };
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
  let opts: { locale: Locale; unitId: string; reservationId?: string } | null = null;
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
      id: `station-unavailable-${++noticeId}`, from: 'system', text: lines[language ?? opts?.locale ?? 'en'],
      at: new Date().toISOString(), final: true,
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
    if (!demoMode || guestLinked) { failUnavailable(); return; }
    await inner.stop().catch(() => {});
    if (stopped) return;
    for (const [, off] of subs) off();
    inner = new MockVoiceClient();
    for (const s of subs) s[1] = inner.onMessage(s[0]);
    await inner.start({ ...opts!, locale: language ?? opts!.locale });
  };
  let inner: VoiceClient = new RealVoiceClient(n => {
    if (n === 'voiceLost' && !demoMode) { failUnavailable(); return; }
    onNotice(n);
    if (n === 'voiceLost') void swapToMock();
  });
  return {
    get live() { return !unavailable && inner.live; },
    get available() { return !unavailable; },
    get humanLink() { return inner.humanLink; },
    async start(o) {
      opts = o;
      guestLinked = !!(o.reservationId && getGuestToken(o.reservationId));
      demoMode = !guestLinked && demoRequested();
      if (!guestLinked && !demoMode) { failUnavailable(); return; }
      try {
        await inner.start(o);
        if (stopped) await inner.stop();
      } catch (e) {
        if (!demoMode) { failUnavailable(); return; }
        if (!stopped) console.info('[station] voice server unavailable, using demo voice:', (e as Error).message);
        if (inner.live) await swapToMock(); // a socket-authorization failure may already have swapped
      }
    },
    stop() { stopped = true; return inner.stop(); },
    sendText: text => { if (unavailable) reportUnavailable(); else if (!stopped) inner.sendText(text); },
    setLanguage(l) { language = l; inner.setLanguage(l); },
    startTalking: () => { if (unavailable) reportUnavailable(); else if (!stopped) inner.startTalking(); },
    stopTalking: () => inner.stopTalking(),
    onMessage(cb) {
      const entry: [(m: ChatMessage) => void, () => void] = [cb, inner.onMessage(cb)];
      subs.push(entry);
      return () => { entry[1](); subs.splice(subs.indexOf(entry), 1); };
    },
  };
}
