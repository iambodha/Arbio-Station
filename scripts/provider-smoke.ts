/** Opt-in, billable connectivity checks. Only synthetic speech is sent. No credentials/content logged. */
import type { Language, ProviderCallbacks, ProviderConfig, SupervisorInput } from '../packages/contracts/src/index';
import { connectVoice, connectTranscription, connectTranslation, supervise } from '../packages/providers/src/index';
import { resamplePcm16Mono } from '../packages/providers/src/audio';
import { ProviderError } from '../packages/providers/src/sanitize';

if (process.env.ALLOW_LIVE_SMOKE_TESTS !== 'true') {
  console.error('Skipped. Set ALLOW_LIVE_SMOKE_TESTS=true explicitly to send a short synthetic provider test.');
  process.exit(2);
}
if (!process.env.GOOGLE_API_KEY || !process.env.GRADIUM_API_KEY) {
  console.error('Missing Google or Gradium configuration. No values were printed.');
  process.exit(2);
}

const config: ProviderConfig = {
  googleApiKey: process.env.GOOGLE_API_KEY,
  gradiumApiKey: process.env.GRADIUM_API_KEY,
  gradiumUrl: process.env.GRADIUM_API_URL ?? 'wss://api.gradium.ai',
  liveModel: process.env.GEMINI_LIVE_MODEL ?? 'gemini-3.8-live-extended-thinking',
  supervisorModel: process.env.GEMINI_SUPERVISOR_MODEL ?? 'gemini-3.5-flash',
  translationModel: '', publicBaseUrl: 'http://localhost:3001',
};
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline) await pause(100);
  return check();
}
const errors: string[] = [];
const callbacks = (override: Partial<ProviderCallbacks>): ProviderCallbacks => ({
  onAudio: () => undefined, onTranscript: () => undefined, onHealth: () => undefined,
  onError: () => { errors.push('provider_error'); }, ...override,
});
let failures = 0;
const report = (label: string, ok: boolean) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failures++; };

async function voiceSample(language: 'en' | 'fr'): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let byteCount = 0;
  let complete = false;
  const voice = await connectVoice(config, language, 0, callbacks({
    onAudio: audio => {
      const pcm = resamplePcm16Mono(audio.pcm, audio.sampleRate, 24000);
      if (byteCount + pcm.byteLength <= 480_000) { chunks.push(pcm); byteCount += pcm.byteLength; }
    },
    onTranscript: item => { if (item.kind === 'assistant' && item.final) complete = true; },
  }));
  try {
    voice.sendText(language === 'en'
      ? 'This is a synthetic connectivity check. Say exactly in English: Hello. The bedroom is cold.'
      : 'Ceci est un test synthétique. Dites exactement en français : Bonjour. Je vais noter le problème de chauffage.');
    await until(() => complete && byteCount > 0, 25_000);
    await pause(300);
  } finally { await voice.close(); }
  const audio = new Uint8Array(byteCount);
  let offset = 0;
  for (const chunk of chunks) { audio.set(chunk, offset); offset += chunk.byteLength; }
  report(`Gemini native speech-thinking (${language}): generated PCM and observable speech transcript`, audio.byteLength > 0 && complete);
  return audio;
}

async function transcribeAndInterpret(audio: Uint8Array, role: 'guest' | 'human', sourceLanguage: Language, targetLanguage: Language): Promise<void> {
  let original = false;
  let translated = false;
  let translatedAudio = false;
  const recipient = role === 'guest' ? 'human' : 'guest';
  const source = { language: sourceLanguage, role, participantId: `synthetic-${role}`, modeEpoch: 0 };
  const settled = await Promise.allSettled([
    connectTranscription(config, source, callbacks({onTranscript: item => { if (item.kind === 'original' && item.text.trim()) original = true; }})),
    connectTranslation(config, {sourceLanguage,targetLanguage,sourceRole:role,participantId:source.participantId,modeEpoch:0}, callbacks({
      onTranscript: item => { if (item.kind === 'translation' && item.text.trim()) translated = true; },
      onAudio: output => { if (output.recipient === recipient && output.source === 'translation' && output.pcm.byteLength > 0) translatedAudio = true; },
    })),
  ]);
  const stt = settled[0].status === 'fulfilled' ? settled[0].value : undefined;
  const translation = settled[1].status === 'fulfilled' ? settled[1].value : undefined;
  try {
    let sequence = 0;
    // Feed real-time 80ms original frames followed by silence for provider VAD flush.
    const padded = new Uint8Array(audio.byteLength + 96_000);
    padded.set(audio);
    for (let offset = 0; offset < padded.byteLength; offset += 3840) {
      const frame = {pcm:padded.subarray(offset, Math.min(offset+3840,padded.byteLength)),sampleRate:24000 as const,sequence:sequence++,modeEpoch:0,participantId:source.participantId,role};
      stt?.sendAudio(frame); translation?.sendAudio(frame);
      await pause(80);
    }
    await until(() => original && translated && translatedAudio, 15_000);
  } finally { await Promise.allSettled([stt?.close(), translation?.close()]); }
  report(`Gradium (${role}): original source transcript received`, original);
  report(`Gradium native S2S (${sourceLanguage}→${targetLanguage}): translated text and recipient PCM received`, translated && translatedAudio);
}

async function supervisorCheck(): Promise<void> {
  const input: SupervisorInput = {
    role:'guest', text:'Where are the extra blankets?',
    sources:[{id:'synthetic-guide-blankets',title:'Synthetic test guide',unitId:'synthetic-unit',version:'1',excerpt:'Extra blankets are on the top shelf of the bedroom wardrobe.',kind:'house',maySpeak:true,mayDisplay:true}],
    session:{id:'synthetic-smoke',unitId:'synthetic-unit',createdAt:new Date().toISOString(),status:'active',mode:'ai',modeEpoch:0,version:1,language:'en',humanLanguage:'fr',transport:'local',participants:[],transcript:[],cards:[],gaps:[],providers:[],demo:false},
  };
  const result = await supervise(config, input);
  report('Contextual supervisor: source-backed structured guidance', result.action === 'answer' && result.sourceIds.includes('synthetic-guide-blankets') && result.text.length > 0);
}

try {
  if (!process.argv.includes('--supervisor-only')) {
    const guest = await voiceSample('en');
    const human = await voiceSample('fr');
    if (guest.byteLength > 0 && human.byteLength > 0) {
      // Independent directions run concurrently, exercising two STT + two S2S streams.
      await Promise.all([
        transcribeAndInterpret(guest, 'guest', 'en', 'fr'),
        transcribeAndInterpret(human, 'human', 'fr', 'en'),
      ]);
    } else { report('Gradium duplex content check: skipped because a source sample is missing', false); }
  }
  await supervisorCheck();
} catch (error) {
  const code = error instanceof ProviderError ? ` (${error.code})` : '';
  report(`Provider adapter request completed without exception${code}`, false);
}
report('No asynchronous provider errors', errors.length === 0);
console.log('This verifies synthetic provider audio and concurrent translation directions, not perceived quality, browser acoustics or production readiness.');
process.exitCode = failures > 0 ? 1 : 0;
