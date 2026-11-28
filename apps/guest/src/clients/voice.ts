import type { Language, SessionCreated, SessionSnapshot, TranscriptItem } from '@arbio-station/contracts';
// Vibbodh's browser runtime, reused as is (apps/web owns these files).
import { ArbioStationSocketClient } from '../../../web/src/lib/wsClient';
import { MicrophoneCapture } from '../../../web/src/media/microphoneCapture';
import { PlaybackController } from '../../../web/src/media/playback';
import { uint8ArrayToBase64 } from '../../../web/src/media/pcm';
import type { Locale } from '../domain/types';
import { t } from '../i18n/i18n';
import { MockVoiceClient } from './mock/voice';
import type { UploadRef } from './types';

export type ChatMessage = { id: string; from: 'guest' | 'station' | 'human' | 'system'; author?: string; text: string; at: string; photo?: UploadRef; final: boolean };
export interface VoiceClient {
  start(opts: { locale: Locale; unitId: string }): Promise<void>;
  stop(): Promise<void>;
  /** Sends a guest turn. The client echoes it back through onMessage, so screens never add guest text themselves. */
  sendText(text: string): void;
  startTalking(): void;
  stopTalking(): void;
  onMessage(cb: (m: ChatMessage) => void): () => void;
  readonly live: boolean;
  /** Real sessions only: the link a teammate opens to join as the human ("Lena"). */
  readonly humanLink?: string;
}

// Vibbodh's server knows en/de/fr only. TODO(connect): Vibbodh adds 'it'.
const toLanguage = (l: Locale): Language => (l === 'it' ? 'en' : l);
const READY_TIMEOUT_MS = 5000;
// 80 ms of 16 kHz PCM16 silence. Gemini's VAD ends a turn after 700 ms of silence, so a released
// push-to-talk button pads with ~1 s of it. ponytail: fixed pad, use the server 'stop'/activityEnd when he exposes one.
const SILENCE = new Uint8Array(2560);
const SILENCE_FRAMES = 12;

/** Gemini voice through Vibbodh's server (POST /api/sessions + WebSocket on /api). */
class RealVoiceClient implements VoiceClient {
  readonly live = true;
  humanLink?: string;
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

  async start({ locale, unitId }: { locale: Locale; unitId: string }): Promise<void> {
    this.language = toLanguage(locale);
    const body = { language: this.language, humanLanguage: 'de' as const, transport: 'local' as const };
    // His schema is strict today, so a body with unitId is a 400: retry without it. TODO(connect): Vibbodh accepts unitId.
    let res = await post({ ...body, unitId });
    if (res.status === 400) res = await post(body);
    if (!res.ok) throw new Error(`session ${res.status}`);
    const created = (await res.json()) as SessionCreated;
    if (created.session.demo) throw new Error('provider keys missing'); // his server's own fallback: use ours instead
    this.humanLink = new URL(created.links.human, location.origin).href;
    console.info('[station] human join link:', this.humanLink);
    this.applySnapshot(created.session);

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket timeout')), READY_TIMEOUT_MS);
      this.socket = new ArbioStationSocketClient(
        { url: `${proto}//${location.host}/api/sessions/${encodeURIComponent(created.session.id)}/socket`, token: created.tokens.guest },
        {
          onEvent: e => {
            if (e.type === 'ready') { clearTimeout(timer); resolve(); }
            else if (e.type === 'snapshot') this.applySnapshot(e.session);
            else if (e.type === 'audio' && e.recipient === 'guest') this.playback.enqueue(e);
            else if (e.type === 'stopped') this.playback.cancelEpoch(e.modeEpoch);
            else if (e.type === 'error') console.warn('[station]', e.code, e.message);
          },
          onState: () => {},
          onError: err => { console.warn('[station]', err.code, err.message); if (err.code === 'socket-authorization') { clearTimeout(timer); reject(new Error(err.code)); } },
        },
      );
      this.socket.connect();
    }).catch(async e => { this.socket?.close(); this.socket = null; throw e; });
  }

  async stop(): Promise<void> {
    this.socket?.close();
    this.socket = null;
    await Promise.allSettled([this.mic?.stop(), this.playback.dispose()]);
    this.mic = null;
  }

  sendText(text: string): void {
    void this.playback.unlock(); // inside the user's gesture, so autoplay allows the reply
    this.socket?.send({ type: 'text', text, language: this.language });
  }

  startTalking(): void {
    void this.playback.unlock();
    this.mic ??= new MicrophoneCapture({
      onFrame: f => this.sendPcm(f.pcm),
      onActivity: () => {},
      onState: () => {},
      onError: err => console.warn('[station] mic', err.code, err.message),
    });
    this.mic.setMuted(false);
    void this.mic.start().catch(() => {}); // MicrophoneCapture already reports denied/unavailable
  }

  stopTalking(): void {
    this.mic?.setMuted(true);
    for (let i = 0; i < SILENCE_FRAMES; i++) this.sendPcm(SILENCE);
  }

  onMessage(cb: (m: ChatMessage) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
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
      const m = toChatMessage(item, s.mode);
      if (!m || this.sent.get(m.id) === m.text + m.final) continue;
      this.sent.set(m.id, m.text + m.final);
      for (const cb of this.listeners) cb(m);
    }
  }
}

const post = (body: object) =>
  fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });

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

/** Real voice when Vibbodh's server answers with provider keys; otherwise the scripted mock. Never throws. */
export function createVoiceClient(): VoiceClient {
  let inner: VoiceClient = new RealVoiceClient();
  const subs: [(m: ChatMessage) => void, () => void][] = [];
  let stopped = false; // a screen can unmount while start() is still connecting
  return {
    get live() { return inner.live; },
    get humanLink() { return inner.humanLink; },
    async start(opts) {
      try {
        await inner.start(opts);
        if (stopped) await inner.stop();
      } catch (e) {
        await inner.stop().catch(() => {});
        if (stopped) return;
        console.info('[station] voice server unavailable, using demo voice:', (e as Error).message);
        for (const [, off] of subs) off();
        inner = new MockVoiceClient();
        for (const s of subs) s[1] = inner.onMessage(s[0]);
        await inner.start(opts);
      }
    },
    stop() { stopped = true; return inner.stop(); },
    sendText: text => inner.sendText(text),
    startTalking: () => inner.startTalking(),
    stopTalking: () => inner.stopTalking(),
    onMessage(cb) {
      const entry: [(m: ChatMessage) => void, () => void] = [cb, inner.onMessage(cb)];
      subs.push(entry);
      return () => { entry[1](); subs.splice(subs.indexOf(entry), 1); };
    },
  };
}
