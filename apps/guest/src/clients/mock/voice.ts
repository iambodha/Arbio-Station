// Scripted "Demo voice" for Anna's story (S01: boiler F.28). Used whenever Vibbodh's server or its provider keys are missing.
import { now } from '../../domain/clock';
import { t } from '../../i18n/i18n';
import type { ChatMessage, VoiceClient } from '../voice';

const HEATER = /heat|heiz|warm|cold|kalt|fredd|riscald|chauff|froid|radiat|stuf|boiler|f\.?28/i;
const TECHNICIAN = /techni|tecnic|when|wann|quand|time|uhr|ora\b|heure|16|visit|besuch/i;
const PERSON = /person|human|mensch|someone|somebody|jemand|persona|quelqu|lena|staff|agent|team/i;

export class MockVoiceClient implements VoiceClient {
  readonly live = false;
  private listeners = new Set<(m: ChatMessage) => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private n = 0;
  private humanJoined = false;

  async start(): Promise<void> {
    this.emit('station', t('station.mock.hello'));
  }

  async stop(): Promise<void> {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }

  sendText(text: string): void {
    this.emit('guest', text);
    if (this.humanJoined) { this.later(1200, () => this.emit('human', t('station.mock.humanReply'))); return; }
    if (PERSON.test(text)) {
      this.later(700, () => this.emit('station', t('station.mock.handover')));
      this.later(3700, () => { this.humanJoined = true; this.emit('human', t('station.mock.humanJoined')); });
      return;
    }
    const key = HEATER.test(text) ? 'heater' : TECHNICIAN.test(text) ? 'technician' : 'fallback';
    this.later(700, () => this.emit('station', t(`station.mock.${key}`)));
  }

  startTalking(): void {}
  /** Pretends the guest asked about the heater out loud. */
  stopTalking(): void { this.sendText(t('station.mock.voiceTurn')); }

  onMessage(cb: (m: ChatMessage) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(from: ChatMessage['from'], text: string): void {
    const author = from === 'station' ? t('station.author.ai') : from === 'human' ? t('station.mock.lena') : undefined;
    const m: ChatMessage = { id: `mock-${++this.n}`, from, text, at: now().toISOString(), final: true, ...(author ? { author } : {}) };
    for (const cb of this.listeners) cb(m);
  }

  private later(ms: number, fn: () => void): void {
    const id = setTimeout(() => { this.timers.delete(id); fn(); }, ms);
    this.timers.add(id);
  }
}
