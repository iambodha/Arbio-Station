import { LiveServerMessage, type LiveCallbacks, type LiveConnectConfig } from '@google/genai';
import type { ProviderCallbacks, ProviderConfig } from '@arbio-station/voice-contracts';
import { describe, expect, it, vi } from 'vitest';
import { connectVoice, type GeminiLiveSessionLike } from '../voice.js';

const config: ProviderConfig = {
  googleApiKey: 'test-google-key', liveModel: 'test-live-model', supervisorModel: 'test-supervisor',
  translationModel: 'test-translation', gradiumApiKey: '', gradiumUrl: '',
  vonageApplicationId: '', vonagePrivateKey: '', publicBaseUrl: 'http://localhost:3001',
};

function recorder() {
  const errors: Array<{ code: string; message: string }> = [];
  const transcripts: unknown[] = [];
  const callbacks: ProviderCallbacks = {
    onError: error => errors.push(error), onTranscript: item => transcripts.push(item),
    onAudio: () => undefined, onHealth: () => undefined, onInterrupted: () => undefined,
  };
  return { errors, transcripts, callbacks };
}

function socket() {
  return {
    sendRealtimeInput: vi.fn(), sendClientContent: vi.fn(), sendToolResponse: vi.fn(), close: vi.fn(),
  } satisfies GeminiLiveSessionLike;
}

function handle(callbacks: LiveCallbacks, value = 'opaque-resume-handle') {
  message(callbacks, { sessionResumptionUpdate: { resumable: true, newHandle: value } });
}

function message(callbacks: LiveCallbacks, value: Partial<LiveServerMessage>) {
  callbacks.onmessage(Object.assign(new LiveServerMessage(), value));
}

describe('Gemini Live session resumption', () => {
  it('queues input through GoAway and installs the replacement before marking it ready', async () => {
    const rec = recorder();
    const calls: Array<{ callbacks: LiveCallbacks; config: LiveConnectConfig }> = [];
    const first = socket();
    const second = socket();
    let finishResume!: (session: GeminiLiveSessionLike) => void;
    const connection = await connectVoice(config, 'it', 1, rec.callbacks, {
      connectLiveSession: async params => {
        calls.push(params);
        if (calls.length === 1) return first;
        return new Promise(resolve => { finishResume = resolve; });
      },
    });
    expect(calls[0]!.config.sessionResumption).toEqual({});
    expect(JSON.stringify(calls[0]!.config.systemInstruction)).toContain('Italian (it)');
    handle(calls[0]!.callbacks);
    message(calls[0]!.callbacks, { goAway: { timeLeft: '5s' } });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.config.sessionResumption).toEqual({ handle: 'opaque-resume-handle' });
    connection.sendText('Il riscaldamento non funziona');
    calls[1]!.callbacks.onopen?.();
    expect(first.sendClientContent).not.toHaveBeenCalled();
    finishResume(second);
    await vi.waitFor(() => expect(second.sendClientContent).toHaveBeenCalledTimes(1));
    expect(first.close).toHaveBeenCalledTimes(1);
    calls[0]!.callbacks.onclose?.({ code: 1006, reason: 'late old close' } as CloseEvent);
    calls[0]!.callbacks.onerror?.({ message: 'late old error' } as ErrorEvent);
    message(calls[0]!.callbacks, { serverContent: { inputTranscription: { text: 'stale' }, turnComplete: true } });
    expect(rec.errors).toEqual([]);
    expect(rec.transcripts).toEqual([]);
    await connection.close();
    calls[1]!.callbacks.onclose?.({ code: 1000 } as CloseEvent);
    expect(calls).toHaveLength(2);
  });

  it('resumes unexpected closes only eight times before reporting a full reconnect', async () => {
    const rec = recorder();
    const calls: Array<{ callbacks: LiveCallbacks; config: LiveConnectConfig }> = [];
    const sockets: ReturnType<typeof socket>[] = [];
    const connection = await connectVoice(config, 'en', 1, rec.callbacks, {
      connectLiveSession: async params => {
        calls.push(params);
        const session = socket();
        sockets.push(session);
        return session;
      },
    });
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = calls.at(-1)!.callbacks;
      handle(current, `resume-${attempt}`);
      current.onclose?.({ code: 1006 } as CloseEvent);
      await vi.waitFor(() => expect(calls).toHaveLength(attempt + 2));
      await vi.waitFor(() => expect(sockets[attempt]!.close).toHaveBeenCalledTimes(1));
    }
    calls.at(-1)!.callbacks.onclose?.({ code: 1006 } as CloseEvent);
    expect(calls).toHaveLength(9);
    expect(rec.errors).toEqual([expect.objectContaining({ code: 'VOICE_DISCONNECTED' })]);
    await connection.close();
  });

  it('drops revoked handles and falls back honestly when a resume fails', async () => {
    const rec = recorder();
    const calls: LiveCallbacks[] = [];
    const first = socket();
    const connection = await connectVoice(config, 'en', 1, rec.callbacks, {
      connectLiveSession: async params => {
        calls.push(params.callbacks);
        if (calls.length > 1) throw new Error('provider unavailable');
        return first;
      },
    });
    handle(calls[0]!);
    message(calls[0]!, { sessionResumptionUpdate: { resumable: false } });
    message(calls[0]!, { goAway: { timeLeft: '5s' } });
    expect(calls).toHaveLength(1);
    handle(calls[0]!);
    message(calls[0]!, { goAway: { timeLeft: '5s' } });
    await vi.waitFor(() => expect(rec.errors).toEqual([expect.objectContaining({ code: 'VOICE_DISCONNECTED' })]));
    expect(first.close).toHaveBeenCalledTimes(1);
    await connection.close();
  });
});
