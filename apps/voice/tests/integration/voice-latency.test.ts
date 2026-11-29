import { expect, it } from 'vitest';
import { LiveServerMessage, type LiveCallbacks, type LiveConnectConfig } from '@google/genai';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeContext, createFakeProviders, DEMO_UNIT } from '../../packages/core/src/testing/fakes';
import { connectVoice } from '../../packages/providers/src/voice';
import { redactCodes } from '../../apps/server/src/arbio/codeGuard';

it('forwards the first native PCM frame before captions and turn completion with the production text guard', async () => {
  const providers = createFakeProviders();
  const context = createFakeContext();
  context.centralAuthority = true;
  context.guardModelText = (_session, text) => redactCodes(text);
  let now = 0;
  let wire!: LiveCallbacks;
  let config!: LiveConnectConfig;
  const arrivals: number[] = [];
  providers.connectVoice = (language, epoch, callbacks) => connectVoice({ googleApiKey: 'dummy-test-key', liveModel: 'gemini-3.8-live', supervisorModel: 'unused', translationModel: 'unused', publicBaseUrl: 'http://localhost' }, language, epoch, callbacks, {
    connectLiveSession: async params => {
      wire = params.callbacks;
      config = params.config;
      return { sendRealtimeInput: () => undefined, sendClientContent: () => undefined, sendToolResponse: () => undefined, close: () => undefined };
    }
  });
  const controller = new SessionController({ providers, context, persistence: new MemoryPersistence(), unitId: DEMO_UNIT, webOrigin: 'http://localhost:5173', now: () => now });
  controller.subscribe({ snapshotChanged: () => undefined, guidance: () => undefined, stopped: () => undefined, audio: () => arrivals.push(now) });
  const message = (serverContent: object) => wire.onmessage(Object.assign(new LiveServerMessage(), { serverContent }));
  try {
    const { session } = await controller.createSession({ language: 'en', humanLanguage: 'fr', transport: 'local' });
    controller.store.join(session.id, 'guest');
    await controller.runtime(session.id).participantJoined();
    const declarations = config.tools?.flatMap(tool => 'functionDeclarations' in tool ? tool.functionDeclarations ?? [] : []);
    expect(declarations?.map(tool => tool.name)).toEqual(['get_house_context']);
    const prompt = JSON.stringify(config.systemInstruction);
    expect(prompt).toContain('Stay & access');
    expect(prompt).toContain('Never say door, access, keybox or lock codes, PINs, or Wi-Fi passwords aloud');
    message({ inputTranscription: { text: 'The heating is broken.' } });
    const pcm = { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(320, 1).toString('base64'), mimeType: 'audio/pcm;rate=24000' } }] } };
    now = 240;
    message(pcm);
    const beforeCaption = [...arrivals];
    now = 300;
    message(pcm);
    now = 950;
    message({ outputTranscription: { text: 'I hear you. The heating is broken.' } });
    now = 2400;
    message({ turnComplete: true });
    console.info(`Synthetic first provider PCM: 240 ms; first runtime sink PCM: ${arrivals[0]} ms; before caption: ${beforeCaption.length} frame(s)`);
    expect(beforeCaption).toEqual([240]);
    expect(arrivals).toEqual([240, 300]);
    expect(controller.store.get(session.id)!.transcript.filter(item => item.kind === 'assistant').map(item => item.text).join(' ')).not.toContain('482913');
  } finally { await controller.shutdown(); }
});
