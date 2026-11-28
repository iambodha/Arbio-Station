import { describe, expect, it, vi } from 'vitest';
import { InteractionStatus, LiveServerMessage, type LiveCallbacks, type LiveSendClientContentParameters } from '@google/genai';
import type { Guidance, ProviderHealth } from '@arbio-station/voice-contracts';
import { connectVoice } from '../../packages/providers/src/voice';

async function wire(model = 'gemini-3.8-live') {
  let callbacks!: LiveCallbacks;
  const health: ProviderHealth[] = [];
  const errors: string[] = [];
  const clientMessages: LiveSendClientContentParameters[] = [];
  let audioCount = 0;
  const connection = await connectVoice({ googleApiKey: 'dummy-test-key', liveModel: model, supervisorModel: 'unused', translationModel: 'unused', publicBaseUrl: 'http://localhost' }, 'en', 0, {
    onTranscript: () => undefined, onAudio: () => { audioCount += 1; },
    onHealth: update => health.push(update), onError: error => errors.push(error.code)
  }, {
    connectLiveSession: async params => {
      callbacks = params.callbacks;
      return { sendRealtimeInput: () => undefined, sendClientContent: message => clientMessages.push(message), close: () => undefined };
    }
  });
  const audioMessage = () => callbacks.onmessage(Object.assign(new LiveServerMessage(), { serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(320, 1).toString('base64'), mimeType: 'audio/pcm;rate=24000' } }] } } }));
  return { connection, callbacks, health, errors, clientMessages, audioCount: () => audioCount, audioMessage };
}

describe('voice boundary acceptance from independent review', () => {
  it('reports an unexpected closed voice stream as failed so core can reconnect it', async () => {
    const h = await wire();
    try {
      h.callbacks.onclose?.({ code: 1006, reason: '' } as CloseEvent);
      expect(h.health.some(update => update.state === 'failed')).toBe(true);
      expect(h.errors).toContain('VOICE_DISCONNECTED');
    } finally { await h.connection.close(); }
  });

  it('honors Stop before the first reply chunk despite continuing silent microphone frames', async () => {
    vi.useFakeTimers();
    const h = await wire();
    try {
      h.connection.sendText('Please explain the house information.');
      h.connection.interrupt();
      h.connection.sendAudio({ participantId: 'guest', role: 'guest', modeEpoch: 0, sampleRate: 16000, sequence: 0, pcm: new Uint8Array(320) });
      h.audioMessage();
      expect(h.audioCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(6_000);
      h.connection.sendAudio({ participantId: 'guest', role: 'guest', modeEpoch: 0, sampleRate: 16000, sequence: 1, pcm: new Uint8Array(320) });
      h.audioMessage();
      expect(h.audioCount(),'Elapsed time alone must not make the stopped response audible again').toBe(0);
      h.connection.sendText('A new guest question.');
      h.audioMessage();
      expect(h.audioCount()).toBe(1);
    } finally { await h.connection.close(); vi.useRealTimers(); }
  });

  it('keeps Extended Thinking busy after an IN_PROGRESS utterance and waits for IDLE before seeding guidance', async () => {
    const h = await wire('gemini-3.8-live-extended-thinking');
    const guidance: Guidance = { id: 'hint-1', sessionId: 'synthetic-session', basedOnVersion: 1, modeEpoch: 0, action: 'answer', text: 'Approved blankets fact.', sourceIds: ['synthetic-house'], uncertainties: [], createdAt: '2026-11-27T00:00:00Z', status: 'applied' };
    try {
      h.audioMessage();
      h.callbacks.onmessage(Object.assign(new LiveServerMessage(), { serverContent: { turnComplete: true, interactionStatus: InteractionStatus.IN_PROGRESS } }));
      h.connection.guide(guidance);
      expect(h.clientMessages).toHaveLength(0);
      h.audioMessage();
      expect(h.audioCount()).toBe(2);
      h.callbacks.onmessage(Object.assign(new LiveServerMessage(), { serverContent: { turnComplete: true, interactionStatus: InteractionStatus.IDLE } }));
      expect(h.clientMessages).toHaveLength(1);
      expect(h.clientMessages[0]?.turnComplete).toBe(false);
    } finally { await h.connection.close(); }
  });
});
