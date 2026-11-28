/** Opt-in live voice audition. Uses typed synthetic guest turns only and never prints credentials. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI, Modality, type LiveConnectConfig } from '@google/genai';
import WebSocket, { type RawData } from 'ws';
import { z } from 'zod';
import { VOICE_SYSTEM_PROMPT } from '../packages/prompts/src/index';

const SAMPLE_RATE = 24_000;
const SILENCE_BYTES = SAMPLE_RATE * 2 * 0.6;
const CONNECT_TIMEOUT_MS = 15_000;
const TURN_TIMEOUT_MS = 45_000;
const OPENAI_REALTIME_URL = 'wss://api.openai.com/v1/realtime?model=gpt-realtime';

const GUEST_TURNS = [
  "Hi! We just arrived, it's freezing in here and honestly I've been travelling for eleven hours.",
  "The radiator in the bedroom is on five but it's still cold. We tried the living room one too, same thing.",
  'Okay thanks. Also, is there a place to get a decent coffee nearby?'
] as const;

const voiceNameSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const envNameSchema = z.string().trim().min(1).max(128);

interface CliArgs {
  help: boolean;
  openai: boolean;
  geminiVoices: string[];
  openAiVoices: string[];
}

interface AuditionTurn {
  input: string;
  transcript: string;
  audio: Buffer[];
}

interface VoiceAuditionResult {
  provider: 'gemini' | 'openai';
  voice: string;
  status: 'completed' | 'failed';
  turns: AuditionTurn[];
  error?: string;
  turnFiles: Array<string | undefined>;
  allFile?: string;
}

interface GeminiTurnState extends AuditionTurn {
  done: Promise<void>;
  finish: () => void;
}

const realtimeEventSchema = z.object({
  type: z.string(),
  delta: z.string().optional(),
  transcript: z.string().optional(),
  error: z.object({ message: z.string().optional() }).optional(),
  response: z.object({ status: z.string().optional() }).optional(),
  item: z.object({
    role: z.string().optional(),
    content: z.array(z.object({
      type: z.string().optional(),
      transcript: z.string().optional()
    })).optional()
  }).optional()
});
type RealtimeEvent = z.infer<typeof realtimeEventSchema>;

const geminiMessageSchema = z.object({
  serverContent: z.object({
    turnComplete: z.boolean().optional(),
    outputTranscription: z.object({ text: z.string().optional() }).optional(),
    modelTurn: z.object({
      parts: z.array(z.object({
        thought: z.boolean().optional(),
        inlineData: z.object({
          data: z.string().optional(),
          mimeType: z.string().optional()
        }).optional()
      })).optional()
    }).optional()
  }).optional()
});

function usage(): string {
  return [
    'Usage: node --import tsx --env-file-if-exists=.env.local scripts/voice-audition.ts [options]',
    '',
    'Options:',
    '  --voices <a,b,c>          Gemini voices (default: Puck,Charon,Fenrir,Achird,Sadachbia,Laomedeia,Zephyr,Umbriel)',
    '  --voices=<a,b,c>          Same as above',
    '  --openai                  Also audition OpenAI Realtime when CHATGPT_API_KEY is configured',
    '  --openai-voices <a,b>     OpenAI voices (default: marin,cedar)',
    '  --help                    Show this help',
    '',
    'Requires ALLOW_LIVE_SMOKE_TESTS=true and GOOGLE_API_KEY. Live provider calls are billable.'
  ].join('\n');
}

function failUsage(message: string): never {
  console.error(message);
  process.exit(2);
}

function parseVoiceList(raw: string | undefined, fallback: string[], label: string): string[] {
  const values = (raw ?? fallback.join(',')).split(',').map(value => value.trim()).filter(Boolean);
  const parsed = z.array(voiceNameSchema).safeParse(values);
  if (!parsed.success || parsed.data.length === 0) {
    failUsage(`Invalid ${label}; use a comma-separated list of letters, numbers, underscores or hyphens.`);
  }
  return [...new Set(parsed.data)];
}

function parseArgs(argv: string[]): CliArgs {
  let help = false;
  let openai = false;
  let voicesRaw: string | undefined;
  let openAiVoicesRaw: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--openai') {
      openai = true;
    } else if (arg === '--voices') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) failUsage('Missing value for --voices.');
      voicesRaw = value;
      index += 1;
    } else if (arg?.startsWith('--voices=')) {
      voicesRaw = arg.slice('--voices='.length);
    } else if (arg === '--openai-voices') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) failUsage('Missing value for --openai-voices.');
      openAiVoicesRaw = value;
      index += 1;
    } else if (arg?.startsWith('--openai-voices=')) {
      openAiVoicesRaw = arg.slice('--openai-voices='.length);
    } else {
      failUsage('Unknown audition argument. Run with --help for usage.');
    }
  }

  return {
    help,
    openai,
    geminiVoices: parseVoiceList(voicesRaw, ['Puck', 'Charon', 'Fenrir', 'Achird', 'Sadachbia', 'Laomedeia', 'Zephyr', 'Umbriel'], 'Gemini voice list'),
    openAiVoices: parseVoiceList(openAiVoicesRaw, ['marin', 'cedar'], 'OpenAI voice list')
  };
}

function envName(name: string, fallback: string): string {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const parsed = envNameSchema.safeParse(raw);
  if (!parsed.success) failUsage(`Invalid ${name}; expected a non-empty short value.`);
  return parsed.data;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function safeError(raw: unknown, secrets: Array<string | undefined>): string {
  let text = raw instanceof Error
    ? raw.message
    : typeof raw === 'string'
      ? raw
      : 'Provider operation failed';
  for (const secret of secrets) {
    if (!secret || secret.trim().length < 4) continue;
    for (const variant of new Set([secret, encodeURIComponent(secret)])) {
      text = text.split(variant).join('[REDACTED]');
    }
  }
  text = text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, '[REDACTED_PRIVATE_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\b(Bearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:key|api_key|apiKey|token|secret|access_token)=)[^&\s#]+/gi, '$1[REDACTED]')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'Provider operation failed';
  return text.length > 280 ? `${text.slice(0, 279)}…` : text;
}

function makeWav(chunks: Buffer[]): Buffer {
  const pcm = Buffer.concat(chunks);
  if (pcm.length % 2 !== 0) throw new Error('Provider returned malformed odd-length PCM16 audio');
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function newGeminiTurn(input: string): GeminiTurnState {
  let finish!: () => void;
  const done = new Promise<void>(resolve => {
    finish = resolve;
  });
  return { input, transcript: '', audio: [], done, finish };
}

type GeminiLiveSession = Awaited<ReturnType<GoogleGenAI['live']['connect']>>;

async function connectGeminiWithTimeout(pending: Promise<GeminiLiveSession>): Promise<GeminiLiveSession> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Gemini Live connect timed out')), CONNECT_TIMEOUT_MS);
      })
    ]);
  } catch (error) {
    pending.then(session => session.close(), () => undefined);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function auditionGeminiVoice(voice: string, apiKey: string, model: string, apiVersion: string): Promise<VoiceAuditionResult> {
  const turns: AuditionTurn[] = [];
  const providerErrors: string[] = [];
  let active: GeminiTurnState | undefined;
  let session: GeminiLiveSession | undefined;
  let closedByProvider = false;

  try {
    const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion } });
    const config: LiveConnectConfig = {
      responseModalities: [Modality.AUDIO],
      outputAudioTranscription: {},
      systemInstruction: VOICE_SYSTEM_PROMPT,
      temperature: 1,
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: voice }
        }
      }
    };

    const pending = ai.live.connect({
      model,
      config,
      callbacks: {
        onmessage: message => {
          const turn = active;
          const parsed = geminiMessageSchema.safeParse(message);
          if (!parsed.success) {
            providerErrors.push('Gemini returned a malformed Live event');
            turn?.finish();
            return;
          }
          const content = parsed.data.serverContent;
          if (!turn || !content) return;
          if (content.outputTranscription?.text) turn.transcript += content.outputTranscription.text;
          for (const part of content.modelTurn?.parts ?? []) {
            if (part.thought || typeof part.inlineData?.data !== 'string') continue;
            const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? '')?.[1] ?? SAMPLE_RATE);
            if (rate !== SAMPLE_RATE) {
              providerErrors.push('Gemini returned a non-24 kHz audio stream');
              continue;
            }
            turn.audio.push(Buffer.from(part.inlineData.data, 'base64'));
          }
          if (content.turnComplete) turn.finish();
        },
        onerror: error => {
          providerErrors.push(safeError(error, [apiKey]));
          active?.finish();
        },
        onclose: () => {
          closedByProvider = true;
          active?.finish();
        }
      }
    });
    session = await connectGeminiWithTimeout(pending);

    for (const input of GUEST_TURNS) {
      const turn = newGeminiTurn(input);
      active = turn;
      turns.push(turn);
      session.sendClientContent({ turns: [{ role: 'user', parts: [{ text: input }] }], turnComplete: true });
      await withTimeout(turn.done, TURN_TIMEOUT_MS, `Gemini turn for ${voice}`);
      active = undefined;
      if (closedByProvider) throw new Error('Gemini Live closed before the audition completed');
      if (providerErrors.length > 0) throw new Error(providerErrors[0]);
      if (turn.audio.length === 0) throw new Error('Gemini returned no audio for a typed turn');
      await sleep(250);
    }

    return { provider: 'gemini', voice, status: 'completed', turns, turnFiles: [] };
  } catch (error) {
    const message = [safeError(error, [apiKey]), ...providerErrors].filter(Boolean).join('; ');
    return { provider: 'gemini', voice, status: 'failed', turns, error: message, turnFiles: [] };
  } finally {
    active = undefined;
    session?.close();
    await sleep(200);
  }
}

function rawDataToString(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function parseRealtimeEvent(data: RawData): RealtimeEvent {
  return realtimeEventSchema.parse(JSON.parse(rawDataToString(data)));
}

function waitForRealtimeEvent(socket: WebSocket, predicate: (event: RealtimeEvent) => boolean, timeoutMs: number, description: string): Promise<RealtimeEvent> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const succeed = (event: RealtimeEvent) => {
      cleanup();
      resolve(event);
    };
    const onMessage = (data: RawData) => {
      let event: RealtimeEvent;
      try {
        event = parseRealtimeEvent(data);
      } catch (error) {
        fail(error);
        return;
      }
      if (event.type === 'error') {
        fail(new Error(event.error?.message ?? 'OpenAI Realtime API error'));
      } else if (predicate(event)) {
        succeed(event);
      }
    };
    const onError = (error: Error) => fail(error);
    const onClose = () => fail(new Error(`OpenAI Realtime socket closed while ${description}`));
    const timer = setTimeout(() => fail(new Error(`Timed out while ${description}`)), timeoutMs);
    socket.on('message', onMessage);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

function transcriptFromRealtimeItem(event: RealtimeEvent): string {
  if (event.item?.role !== 'assistant') return '';
  return (event.item.content ?? [])
    .filter(part => part.type === 'output_audio' && typeof part.transcript === 'string')
    .map(part => part.transcript)
    .join('');
}

function collectOpenAiTurn(socket: WebSocket, input: string): Promise<AuditionTurn> {
  return new Promise((resolve, reject) => {
    const turn: AuditionTurn = { input, transcript: '', audio: [] };
    let transcriptDelta = '';
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const succeed = () => {
      cleanup();
      resolve(turn);
    };
    const onMessage = (data: RawData) => {
      let event: RealtimeEvent;
      try {
        event = parseRealtimeEvent(data);
      } catch (error) {
        fail(error);
        return;
      }

      if (event.type === 'response.output_audio.delta' && event.delta) {
        turn.audio.push(Buffer.from(event.delta, 'base64'));
      } else if (event.type === 'response.output_audio_transcript.delta' && event.delta) {
        transcriptDelta += event.delta;
      } else if (event.type === 'response.output_audio_transcript.done' && event.transcript) {
        turn.transcript = event.transcript;
      } else if (event.type === 'conversation.item.done' && !turn.transcript) {
        turn.transcript = transcriptFromRealtimeItem(event);
      } else if (event.type === 'response.done') {
        if (!turn.transcript) turn.transcript = transcriptDelta;
        const status = event.response?.status;
        if (status && status !== 'completed') {
          fail(new Error(`OpenAI response finished with status ${status}`));
        } else {
          succeed();
        }
      } else if (event.type === 'error') {
        fail(new Error(event.error?.message ?? 'OpenAI Realtime API error'));
      }
    };
    const onError = (error: Error) => fail(error);
    const onClose = () => fail(new Error('OpenAI Realtime socket closed during a response'));
    const timer = setTimeout(() => fail(new Error(`OpenAI turn timed out for input: ${input}`)), TURN_TIMEOUT_MS);
    socket.on('message', onMessage);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

function sendRealtimeEvent(socket: WebSocket, event: Record<string, unknown>): void {
  socket.send(JSON.stringify(event));
}

async function auditionOpenAiVoice(voice: string, apiKey: string): Promise<VoiceAuditionResult> {
  const turns: AuditionTurn[] = [];
  const socket = new WebSocket(OPENAI_REALTIME_URL, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });

  try {
    await waitForRealtimeEvent(socket, event => event.type === 'session.created', CONNECT_TIMEOUT_MS, 'waiting for session.created');
    sendRealtimeEvent(socket, {
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        instructions: VOICE_SYSTEM_PROMPT,
        audio: {
          output: {
            format: { type: 'audio/pcm', rate: SAMPLE_RATE },
            voice
          }
        }
      }
    });
    await waitForRealtimeEvent(socket, event => event.type === 'session.updated', CONNECT_TIMEOUT_MS, 'waiting for session.updated');

    for (const input of GUEST_TURNS) {
      if (socket.readyState !== WebSocket.OPEN) throw new Error('OpenAI Realtime socket closed before all audition turns completed');
      sendRealtimeEvent(socket, {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: input }]
        }
      });
      sendRealtimeEvent(socket, { type: 'response.create' });
      const turn = await collectOpenAiTurn(socket, input);
      if (turn.audio.length === 0) throw new Error('OpenAI Realtime returned no audio for a typed turn');
      turns.push(turn);
      await sleep(250);
    }

    return { provider: 'openai', voice, status: 'completed', turns, turnFiles: [] };
  } catch (error) {
    return { provider: 'openai', voice, status: 'failed', turns, error: safeError(error, [apiKey]), turnFiles: [] };
  } finally {
    if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) socket.close();
    await sleep(100);
  }
}

async function writeResultAudio(result: VoiceAuditionResult, directory: string): Promise<void> {
  result.turnFiles = [];
  for (const [index, turn] of result.turns.entries()) {
    if (turn.audio.length === 0) {
      result.turnFiles.push(undefined);
      continue;
    }
    const file = `${result.voice}-turn${index + 1}.wav`;
    await writeFile(path.join(directory, file), makeWav(turn.audio));
    result.turnFiles.push(file);
  }

  const concatenated: Buffer[] = [];
  let firstAudio = true;
  for (const turn of result.turns) {
    if (turn.audio.length === 0) continue;
    if (!firstAudio) concatenated.push(Buffer.alloc(SILENCE_BYTES));
    concatenated.push(...turn.audio);
    firstAudio = false;
  }
  if (concatenated.length > 0) {
    const file = `${result.voice}-all.wav`;
    await writeFile(path.join(directory, file), makeWav(concatenated));
    result.allFile = file;
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function providerLabel(provider: VoiceAuditionResult['provider']): string {
  return provider === 'gemini' ? 'Gemini Live' : 'OpenAI Realtime';
}

function renderIndex(results: VoiceAuditionResult[], generatedAt: Date, geminiModel: string): string {
  const resultMarkup = results.map(result => {
    const turns = result.turns.map((turn, index) => {
      const file = result.turnFiles[index];
      return `<section class="turn">
  <h4>Turn ${index + 1}</h4>
  <p class="guest"><strong>Guest:</strong> ${escapeHtml(turn.input)}</p>
  ${file ? `<audio controls preload="none" src="${encodeURIComponent(file)}"></audio>` : '<p class="missing">No audio captured for this turn.</p>'}
  <p class="transcript"><strong>Arbio Station transcription:</strong> ${escapeHtml(turn.transcript || 'No output transcription captured.')}</p>
</section>`;
    }).join('\n');

    return `<article class="voice ${result.status}">
  <h2>${providerLabel(result.provider)} · ${escapeHtml(result.voice)}</h2>
  <p class="status">${result.status === 'completed' ? 'Completed live audition' : `Failed: ${escapeHtml(result.error ?? 'unknown error')}`}</p>
  ${result.allFile ? `<audio class="all" controls preload="none" src="${encodeURIComponent(result.allFile)}"></audio>` : '<p class="missing">No combined audio captured.</p>'}
  <details open>
    <summary>Turns and output transcriptions</summary>
    ${turns || '<p class="missing">No turns reached completion.</p>'}
  </details>
</article>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Arbio Station voice audition</title>
<style>
:root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f7f3ec; color: #241f1a; }
body { margin: 0; padding: 32px; }
main { max-width: 980px; margin: 0 auto; }
h1 { margin: 0 0 8px; font-size: 32px; }
.meta, .status, .missing { color: #675d52; }
.voice { background: #fffdf9; border: 1px solid #e3dacd; border-radius: 18px; padding: 22px; margin: 22px 0; box-shadow: 0 8px 24px rgb(64 45 20 / 8%); }
.voice.failed { border-color: #d89a8d; }
.voice h2 { margin-top: 0; }
audio { width: 100%; margin: 8px 0 16px; }
audio.all { margin-bottom: 18px; }
.turn { border-top: 1px solid #eee4d6; padding-top: 14px; margin-top: 14px; }
.turn h4 { margin: 0 0 8px; }
.guest, .transcript { white-space: pre-wrap; line-height: 1.45; }
.transcript { background: #f7f3ec; border-radius: 10px; padding: 10px 12px; }
summary { cursor: pointer; font-weight: 650; }
</style>
</head>
<body>
<main>
  <h1>Arbio Station voice audition</h1>
  <p class="meta">Live provider output — not a mock or demo render. Generated ${escapeHtml(generatedAt.toISOString())}. Gemini model: ${escapeHtml(geminiModel)}. Output files are 24 kHz mono PCM16 WAV; combined files use 600 ms silence between turns.</p>
  ${resultMarkup}
</main>
</body>
</html>
`;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(usage());
  process.exit(0);
}
if (args.openai && args.geminiVoices.some(voice => args.openAiVoices.includes(voice))) {
  failUsage('Gemini and OpenAI voice names must not overlap because audition filenames are voice-based.');
}

const googleApiKey = process.env.GOOGLE_API_KEY;
if (process.env.ALLOW_LIVE_SMOKE_TESTS !== 'true' || !googleApiKey) {
  console.error('Voice audition requires ALLOW_LIVE_SMOKE_TESTS=true and configured Google access. No values were printed.');
  process.exit(2);
}

const geminiModel = envName('GEMINI_LIVE_MODEL', 'gemini-3.8-live');
const geminiApiVersion = envName('GEMINI_LIVE_API_VERSION', 'v1beta');
const generatedAt = new Date();
const timestamp = generatedAt.toISOString().replace(/[:.]/g, '-');
const outputDirectory = path.join('.data', 'voice-audition', timestamp);
await mkdir(outputDirectory, { recursive: true });

const results: VoiceAuditionResult[] = [];
for (const voice of args.geminiVoices) {
  console.log(`Auditioning Gemini voice ${voice} with ${geminiModel}...`);
  const result = await auditionGeminiVoice(voice, googleApiKey, geminiModel, geminiApiVersion);
  try {
    await writeResultAudio(result, outputDirectory);
  } catch (error) {
    result.status = 'failed';
    result.error = [result.error, safeError(error, [googleApiKey])].filter(Boolean).join('; ');
  }
  results.push(result);
  console.log(`Gemini ${voice}: ${result.status}`);
}

if (args.openai) {
  const chatGptApiKey = process.env.CHATGPT_API_KEY;
  if (!chatGptApiKey) {
    console.log('Skipping OpenAI audition: --openai was passed but CHATGPT_API_KEY is not configured.');
  } else {
    for (const voice of args.openAiVoices) {
      console.log(`Auditioning OpenAI Realtime voice ${voice}...`);
      const result = await auditionOpenAiVoice(voice, chatGptApiKey);
      try {
        await writeResultAudio(result, outputDirectory);
      } catch (error) {
        result.status = 'failed';
        result.error = [result.error, safeError(error, [googleApiKey, chatGptApiKey])].filter(Boolean).join('; ');
      }
      results.push(result);
      console.log(`OpenAI ${voice}: ${result.status}`);
    }
  }
}

await writeFile(path.join(outputDirectory, 'index.html'), renderIndex(results, generatedAt, geminiModel));
console.log(`Saved voice audition index: ${path.join(outputDirectory, 'index.html')}`);
if (results.some(result => result.status === 'failed')) {
  process.exitCode = 1;
}
