import type { ConnectionState } from '@arbio-station/voice-client/lib/sessionReducer';
import { StationSocketClient } from '@arbio-station/voice-client/lib/stationSocket';
import { MicrophoneCapture } from '@arbio-station/voice-client/media/microphoneCapture';
import { PlaybackController } from '@arbio-station/voice-client/media/playback';
import { uint8ArrayToBase64 } from '@arbio-station/voice-client/media/pcm';
import type { Language, ServerEvent, SessionSnapshot, TicketProposal, TranscriptItem } from '@arbio-station/voice-protocol';
import { VOICE_URL, httpUrl, wsUrl } from '../config';
import type { Locale } from '../i18n/i18n';

/**
 * Talk to Station: one voice/chat session with the voice server (docs/product/CONTRACTS.md §3, §3b).
 * POST /voice/api/sessions with the guest token, then the session WebSocket. No scripted fallback:
 * when the server or its provider keys are missing, the session reports `unavailable` and the screen
 * says so.
 */

/**
 * The voice server's languages. Italian is being added to voice-protocol's `languageSchema`
 * (Agent B). Until it lands, Italian guests talk to Station in English. This is the only place
 * that maps it: when `'it'` is in `languageSchema`, return `l` unchanged.
 */
export const toVoiceLanguage = (l: Locale): Language => l;

export type ChatMessage = { id: string; from: 'guest' | 'station' | 'team' | 'system'; text: string; at: string; final: boolean };
export type Unavailable = 'no_voice' | 'server' | 'auth' | 'lost';
export type SessionStatus = { state: 'connecting' } | { state: 'live' } | { state: 'reconnecting' } | { state: 'unavailable'; reason: Unavailable };
export type StationEvent =
  | { type: 'status'; status: SessionStatus }
  /** The mic stopped itself after a stretch of silence. */
  | { type: 'autoStop' }
  | { type: 'message'; message: ChatMessage }
  | { type: 'proposal'; proposal: TicketProposal }
  | { type: 'notice'; notice: 'micDenied' | 'micLost' | 'textRejected' };

type SocketLike = Pick<StationSocketClient, 'connect' | 'send' | 'close' | 'isOpen'>;
type Media = {
  playback: Pick<PlaybackController, 'enqueue' | 'cancelEpoch' | 'setModeEpoch' | 'unlock' | 'dispose'>;
  createMic(cb: { onFrame(pcm: Uint8Array): void; onState(state: string): void; onActivity?(level: number): void }): Pick<MicrophoneCapture, 'start' | 'stop' | 'setMuted'>;
};
export interface StationSessionOptions {
  guestToken: string;
  locale: Locale;
  onEvent(e: StationEvent): void;
  /** For tests. */
  fetch?: typeof fetch;
  createSocket?: (opts: { url: string; token: string }, cb: ConstructorParameters<typeof StationSocketClient>[1]) => SocketLike;
  media?: Media;
}

const START_TIMEOUT_MS = 8_000;
const LOST_AFTER_MS = 15_000;
// 80 ms of 16 kHz PCM16 silence. While the mic is on it streams continuously and Gemini Live's
// own end-of-speech detection closes each turn. When the guest taps stop mid-sentence, ~2 s of
// silence is sent at real-time pace (one frame per 80 ms, never a burst: the voice server drops
// audio above its rate bound) so the last question still gets an answer.
const SILENCE = new Uint8Array(2560);
const SILENCE_FRAMES = 25;
const FRAME_MS = 80;
// Like a phone assistant: the mic turns itself off after this long without the guest speaking
// (and without Station talking back).
const AUTO_STOP_MS = 8_000;
const SPEECH_LEVEL = 0.04;

const defaultMedia = (socket: () => SocketLike | null): Media => ({
  playback: new PlaybackController({
    onState: () => {},
    onAcknowledgement: (itemId, delivery) => socket()?.send({ type: 'playback', itemId, delivery }),
  }),
  createMic: (cb) =>
    new MicrophoneCapture({
      onFrame: (f) => cb.onFrame(f.pcm),
      onActivity: (level) => cb.onActivity?.(level),
      onState: (s) => cb.onState(s),
      onError: () => {},
    }),
});

/** Guest-visible transcript only: never items addressed to staff, never the operator's untranslated original. */
export function toChatMessage(item: TranscriptItem, mode: SessionSnapshot['mode']): ChatMessage | null {
  if (item.recipient && item.recipient !== 'guest') return null;
  const base = { id: item.id, text: item.text, at: item.timestamp, final: item.final };
  if (item.role === 'system' || item.kind === 'notice') return { ...base, from: 'system' };
  if (item.role === 'arbio-station') return { ...base, from: 'station' };
  if (item.role === 'guest' && item.kind === 'original') return { ...base, from: 'guest' };
  if (item.role === 'human' && (item.kind === 'translation' || mode !== 'translated')) return { ...base, from: 'team' };
  return null;
}

type Created = { id: string; token: string; voiceReady: boolean };
function parseCreated(body: unknown): Created | null {
  const b = body as { session?: { id?: unknown; providers?: { id?: unknown; configured?: unknown }[] }; tokens?: { guest?: unknown } } | null;
  const id = b?.session?.id;
  const token = b?.tokens?.guest;
  if (typeof id !== 'string' || typeof token !== 'string') return null;
  const providers = Array.isArray(b?.session?.providers) ? b.session.providers : null;
  const voiceReady = providers ? providers.some((p) => p.id === 'gemini-voice' && p.configured === true) : true;
  return { id, token, voiceReady };
}

export class StationSession {
  private socket: SocketLike | null = null;
  private readonly media: Media;
  private mic: ReturnType<Media['createMic']> | null = null;
  private micState = 'idle';
  private ready = false;
  private stopped = false;
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  private status: SessionStatus = { state: 'connecting' };
  private language: Language;
  private modeEpoch = 0;
  private sequence = 0;
  private sent = new Map<string, string>();
  private lastTextAt = 0;

  constructor(private readonly o: StationSessionOptions) {
    this.language = toVoiceLanguage(o.locale);
    this.media = o.media ?? defaultMedia(() => this.socket);
  }

  get current(): SessionStatus {
    return this.status;
  }

  async start(): Promise<void> {
    this.setStatus({ state: 'connecting' });
    const doFetch = this.o.fetch ?? ((i: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(i, init));
    let created: Created | null = null;
    try {
      const res = await doFetch(httpUrl(VOICE_URL, '/api/sessions'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ guestToken: this.o.guestToken, language: this.language }),
        credentials: 'omit',
        signal: AbortSignal.timeout(START_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) return this.unavailable('auth');
      if (!res.ok) return this.unavailable('server');
      created = parseCreated(await res.json().catch(() => null));
    } catch {
      return this.unavailable('server');
    }
    if (this.stopped) return;
    if (!created) return this.unavailable('server');
    if (!created.voiceReady) return this.unavailable('no_voice');

    const { id, token } = created;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.unavailable('server');
        resolve();
      }, START_TIMEOUT_MS);
      const make = this.o.createSocket ?? ((opts, cb) => new StationSocketClient(opts, cb));
      this.socket = make(
        { url: wsUrl(VOICE_URL, `/api/sessions/${encodeURIComponent(id)}/socket`), token },
        {
          onEvent: (e) => {
            if (e.type === 'ready' && !this.ready) {
              clearTimeout(timer);
              this.ready = true;
              this.setStatus({ state: 'live' });
              resolve();
            }
            this.onServerEvent(e);
          },
          onState: (s) => this.onSocketState(s),
          onError: (err) => {
            if (err.code !== 'socket-authorization' && err.code !== 'socket-replaced') return;
            clearTimeout(timer);
            this.unavailable(err.code === 'socket-authorization' ? 'auth' : 'lost');
            resolve();
          },
        },
      );
      if (this.stopped) {
        clearTimeout(timer);
        resolve();
        return;
      }
      this.socket.connect();
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopSilence();
    this.stopIdleWatch();
    if (this.lostTimer) clearTimeout(this.lostTimer);
    this.socket?.close();
    this.socket = null;
    await Promise.allSettled([this.mic?.stop(), this.media.playback.dispose()]);
    this.mic = null;
  }

  /** A typed guest turn. Not echoed back by the screen's transcript (it shows it at once). */
  sendText(text: string): boolean {
    void this.unlockAudio();
    this.lastTextAt = Date.now();
    return this.socket?.send({ type: 'text', text, language: this.language }) ?? false;
  }

  /** The guest tapped Send / Not now on a ticket proposal. False when the session is not connected. */
  answerProposal(proposalId: string, confirm: boolean): boolean {
    return this.socket?.send({ type: 'ticket_proposal_answer', proposalId, confirm }) ?? false;
  }

  setLanguage(locale: Locale): void {
    this.language = toVoiceLanguage(locale);
  }

  private silenceTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private lastActivityAt = 0;

  private stopIdleWatch(): void {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  private stopSilence(): void {
    if (this.silenceTimer) clearInterval(this.silenceTimer);
    this.silenceTimer = null;
  }

  startTalking(): void {
    this.stopSilence();
    void this.unlockAudio();
    this.lastActivityAt = Date.now();
    this.stopIdleWatch();
    this.idleTimer = setInterval(() => {
      if (Date.now() - this.lastActivityAt < AUTO_STOP_MS) return;
      this.stopIdleWatch();
      this.stopTalking();
      this.o.onEvent({ type: 'autoStop' });
    }, 500);
    this.mic ??= this.media.createMic({
      onFrame: (pcm) => this.sendPcm(pcm),
      onActivity: (level) => {
        if (level >= SPEECH_LEVEL) this.lastActivityAt = Date.now();
      },
      onState: (state) => {
        this.micState = state;
        if (state === 'denied') this.o.onEvent({ type: 'notice', notice: 'micDenied' });
        else if (state === 'unavailable') {
          // The browser lost the microphone (device ended or capture failed): drop this capture so
          // the next tap acquires a fresh one, and tell the guest instead of hiding the controls.
          const dead = this.mic;
          this.mic = null;
          void dead?.stop().catch(() => {});
          this.o.onEvent({ type: 'notice', notice: 'micLost' });
        }
      },
    });
    this.mic.setMuted(false);
    void this.mic.start().catch(() => {}); // MicrophoneCapture reports denied/unavailable through onState
  }

  stopTalking(): void {
    this.stopIdleWatch();
    this.mic?.setMuted(true);
    if (this.micState !== 'muted' && this.micState !== 'capturing') return;
    this.stopSilence();
    let left = SILENCE_FRAMES;
    this.silenceTimer = setInterval(() => {
      this.sendPcm(SILENCE);
      if (--left <= 0) this.stopSilence();
    }, FRAME_MS);
  }

  private async unlockAudio(): Promise<void> {
    try {
      await this.media.playback.unlock(); // inside the user's gesture, so autoplay allows the reply
    } catch {
      /* no audio output: text still works */
    }
  }

  private onServerEvent(e: ServerEvent): void {
    switch (e.type) {
      case 'snapshot':
        this.applySnapshot(e.session);
        return;
      case 'ticket_proposal':
        this.o.onEvent({ type: 'proposal', proposal: e.proposal });
        return;
      case 'audio':
        if (e.recipient === 'guest') {
          this.lastActivityAt = Date.now(); // Station is answering: keep listening for the follow-up
          this.media.playback.enqueue(e);
        }
        return;
      case 'stopped':
        this.media.playback.cancelEpoch(e.modeEpoch);
        return;
      case 'error':
        if (Date.now() - this.lastTextAt < 3_000) this.o.onEvent({ type: 'notice', notice: 'textRejected' });
        return;
      default:
        return;
    }
  }

  private onSocketState(state: ConnectionState): void {
    if (!this.ready || this.stopped || this.status.state === 'unavailable') return;
    if (state === 'connected') {
      if (this.lostTimer) clearTimeout(this.lostTimer);
      this.lostTimer = null;
      this.setStatus({ state: 'live' });
      return;
    }
    if (state === 'closed') return this.unavailable('lost');
    if (this.status.state !== 'reconnecting') this.setStatus({ state: 'reconnecting' });
    this.lostTimer ??= setTimeout(() => this.unavailable('lost'), LOST_AFTER_MS);
  }

  private unavailable(reason: Unavailable): void {
    if (this.stopped || this.status.state === 'unavailable') return;
    if (this.lostTimer) clearTimeout(this.lostTimer);
    this.socket?.close();
    this.socket = null;
    this.setStatus({ state: 'unavailable', reason });
  }

  private setStatus(s: SessionStatus): void {
    this.status = s;
    this.o.onEvent({ type: 'status', status: s });
  }

  private sendPcm(pcm: Uint8Array): void {
    this.socket?.send({ type: 'audio', pcm: uint8ArrayToBase64(pcm), sampleRate: 16000, sequence: ++this.sequence, modeEpoch: this.modeEpoch });
  }

  private applySnapshot(s: SessionSnapshot): void {
    this.modeEpoch = s.modeEpoch;
    this.media.playback.setModeEpoch(s.modeEpoch);
    const superseded = new Set(s.transcript.map((i) => i.supersedes).filter(Boolean));
    for (const item of s.transcript) {
      if (superseded.has(item.id)) continue;
      if (item.provider === 'typed' && item.role === 'guest') continue; // the screen already showed it
      const m = toChatMessage(item, s.mode);
      if (!m || this.sent.get(m.id) === m.text + m.final) continue;
      this.sent.set(m.id, m.text + m.final);
      this.o.onEvent({ type: 'message', message: m });
    }
  }
}
