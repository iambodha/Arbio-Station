/** Explicitly opted-in real-provider check. Uses synthetic facts, never guest data. */
import { mkdir, writeFile } from 'node:fs/promises';
import { GoogleGenAI } from '@google/genai';
import type { Language, SourceReference, VoiceConnection } from '../packages/contracts/src/index';
import { connectVoice } from '../packages/providers/src/voice';

if (process.env.ALLOW_LIVE_SMOKE_TESTS !== 'true' || !process.env.GOOGLE_API_KEY) {
  console.error('Live validation requires explicit opt-in and configured Google access. No values were printed.');
  process.exit(2);
}

const fixture: SourceReference = {
  id: 'synthetic-blankets-v1', title: 'SYNTHETIC house guide', unitId: 'synthetic-unit',
  version: '1', kind: 'house', maySpeak: true, mayDisplay: true,
  excerpt: 'Spare blankets are on the top shelf of the bedroom wardrobe.'
};
const cases: Array<{ language: Language; question: string; expected: RegExp }> = [
  { language: 'en', question: 'Where are the spare blankets in this apartment?', expected: /wardrobe|bedroom/i },
  { language: 'de', question: 'Wo finde ich die zusätzlichen Decken in dieser Wohnung?', expected: /schrank|schlafzimmer/i },
  { language: 'fr', question: 'Où sont les couvertures supplémentaires dans cet appartement ?', expected: /armoire|chambre/i }
];

function wav(chunks: Uint8Array[], sampleRate: number): Buffer {
  const pcm = Buffer.concat(chunks);
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

await mkdir('.data/voice-quality', { recursive: true });
for (const scenario of cases.filter(item => !process.env.VOICE_SMOKE_LANGUAGE || item.language === process.env.VOICE_SMOKE_LANGUAGE)) {
  let connection: VoiceConnection | undefined;
  let lookupCount = 0;
  let transcript = '';
  let hasFixtureCitation = false;
  let sampleRate = 24_000;
  let audioBytes = 0;
  const audio: Uint8Array[] = [];
  const errors: string[] = [];
  const trace: unknown[] = [];
  const deadline = Date.now() + 30_000;
  try {
    connection = await connectVoice({
      googleApiKey: process.env.GOOGLE_API_KEY,
      liveModel: 'gemini-3.8-live', liveApiVersion: 'v1beta',
      voiceName: 'Puck', voiceTemperature: 1,
      supervisorModel: 'unused', translationModel: 'unused', publicBaseUrl: 'http://localhost'
    }, scenario.language, 0, {
      onHealth: () => undefined,
      onError: error => errors.push(error.code),
      onAudio: output => {
        sampleRate = output.sampleRate;
        if (audioBytes + output.pcm.byteLength <= 2_000_000) {
          audio.push(Uint8Array.from(output.pcm)); audioBytes += output.pcm.byteLength;
        }
      },
      onTranscript: item => {
        if (item.role !== 'arbio-station' || item.kind !== 'assistant') return;
        transcript = item.text;
        hasFixtureCitation ||= item.sourceIds.includes(fixture.id);
      },
      onContextRequest: request => {
        lookupCount += 1;
        connection?.provideContext?.(request.id, {
          status: 'ok', retryable: false,
          message: 'Approved synthetic house fact for this fixture only.', sources: [fixture]
        });
      }
    }, process.env.DIAGNOSE_VOICE_TOOL === 'true' ? {
      connectLiveSession: async params => {
        const ai = new GoogleGenAI({ apiKey: params.apiKey, httpOptions: { apiVersion: 'v1beta' } });
        const session = await ai.live.connect({ model: params.model, config: params.config, callbacks: {
          ...params.callbacks,
          onmessage: message => {
            trace.push({ keys: Object.keys(message), toolCalls: message.toolCall?.functionCalls?.map(call => ({ id: call.id, name: call.name })), contentKeys: Object.keys(message.serverContent ?? {}), turnComplete: message.serverContent?.turnComplete, status: message.serverContent?.interactionStatus, outputText: message.serverContent?.outputTranscription?.text, outputFinished: message.serverContent?.outputTranscription?.finished });
            params.callbacks.onmessage(message);
          }
        } });
        return {
          sendRealtimeInput: input => session.sendRealtimeInput(input),
          sendClientContent: input => session.sendClientContent(input),
          sendToolResponse: response => { trace.push({ sentToolResponses: response.functionResponses }); session.sendToolResponse(response); },
          close: () => session.close()
        };
      }
    } : undefined);
    connection.sendText(scenario.question);
    while (Date.now() < deadline && !(audioBytes > 0 && scenario.expected.test(transcript) && hasFixtureCitation)) {
      if (errors.length > 0) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    // Let the short factual response finish arriving; no new turn interrupts it.
    await new Promise(resolve => setTimeout(resolve, 1_000));
    const passed = lookupCount > 0 && lookupCount <= 2 && audioBytes > 0 && hasFixtureCitation && scenario.expected.test(transcript) && errors.length === 0;
    console.log(JSON.stringify({ language: scenario.language, passed, lookupCount, audioBytes, hasFixtureCitation, errorCodes: errors }));
    await writeFile(`.data/voice-quality/adapter-${scenario.language}.json`, JSON.stringify({ syntheticOnly: true, passed, lookupCount, audioBytes, hasFixtureCitation, transcript, trace }, null, 2));
    if (!passed) process.exitCode = 1;
    if (audio.length > 0) await writeFile(`.data/voice-quality/adapter-${scenario.language}.wav`, wav(audio, sampleRate));
  } catch {
    console.log(JSON.stringify({ language: scenario.language, passed: false, reason: 'Live adapter check did not complete; no credential values were printed.' }));
    process.exitCode = 1;
  } finally {
    await connection?.close();
  }
}
