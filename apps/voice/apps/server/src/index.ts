import { join } from 'node:path';
import * as contextModule from '@arbio-station/context';
import * as providersModule from '@arbio-station/providers';
import { JsonFilePersistence, SessionController, type ContextPort } from '@arbio-station/core';
import { createArbioStationServer } from './app';
import { DEFAULT_FIXTURE_CODES, redactCodes, registerKnownCodes } from './arbio/codeGuard';
import { createCentralApi } from './central/client';
import { CentralRelay } from './central/relay';
import { ConfigError, HUMAN_INTERPRETATION, loadServerConfig, providerConfigFrom, readVonagePrivateKey } from './config';
import { recordingEnabled, SessionRecorder } from './recorder';
import { VonageAudioBridge } from './vonage-audio-bridge';
import { bindContext, bindProviders } from './wiring';

/**
 * Boots the local API on loopback. Environment is already loaded by the Node/tsx
 * `--env-file-if-exists` flag; this process never opens dotenv files. Only the optional
 * Vonage private key is read, from the operator-configured path, and never logged.
 *
 * Voice is a pure interface (W4): with ARBIO_API_URL set, every final guest turn goes to the
 * central conversations API and Station only says what that API confirms. There is no local
 * ticket store, triage, correlation or planner in this process.
 */
/** Every log line passes the code guard: no access/backup code is ever logged. */
const log = (message: string): void => { console.log(`[arbio-station-server] ${redactCodes(message)}`); };

const centralUrlOf = (raw: string | undefined): string | null => {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { throw new ConfigError('ARBIO_API_URL must be an http(s) URL.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError('ARBIO_API_URL must be an http(s) URL.');
  return url.origin + url.pathname.replace(/\/+$/, '');
};

async function main(): Promise<void> {
  const config = loadServerConfig(process.env);
  const providerConfig = providerConfigFrom(process.env, config, readVonagePrivateKey(config.vonagePrivateKeyPath));
  const providers = bindProviders(providersModule, { ...providerConfig, centralAuthority: Boolean(centralUrlOf(process.env.ARBIO_API_URL)) });
  let central: CentralRelay | undefined;
  const contextOptions: Parameters<typeof bindContext>[1] = {
    dataDir: join(config.dataDir, 'context'),
    ...(config.voiceExtendedTools ? { voiceExtendedTools: true } : {}),
    ...(providerConfig.tavilyApiKey ? { tavilyApiKey: providerConfig.tavilyApiKey } : {}),
    resolveStayStatus: ({ sessionId }) => (central ? central.stayOf(sessionId) : Promise.resolve(null))
  };
  if (providerConfig.qontextApiKey) contextOptions.qontextApiKey = providerConfig.qontextApiKey;
  if (providerConfig.qontextApiUrl) contextOptions.qontextApiUrl = providerConfig.qontextApiUrl;
  const baseContext = await bindContext(contextModule, contextOptions);
  registerKnownCodes(DEFAULT_FIXTURE_CODES);
  // The code guard sits on every model input and output path (Gemini Live, supervisor, transcript).
  const context: ContextPort = { ...baseContext, centralAuthority: true, guardModelText: (_sessionId, text) => redactCodes(text) };

  const recorder = recordingEnabled(process.env) ? new SessionRecorder({ dataDir: config.dataDir, log, warn: log }) : null;
  const controller = new SessionController({
    providers, context, unitId: config.unitId, webOrigin: config.webOrigin,
    persistence: new JsonFilePersistence(config.dataDir, { debounceMs: 250, warn: log, redactText: redactCodes }), warn: log,
    ...(recorder ? { sessionProviders: (id: string) => recorder.providersFor(id, providers) } : {})
  });
  recorder?.attach(controller);
  controller.startSweeper();

  const centralUrl = centralUrlOf(process.env.ARBIO_API_URL);
  central = centralUrl
    ? new CentralRelay({
        api: createCentralApi({ baseUrl: centralUrl }),
        speaker: { say: (sessionId, text) => { controller.stationLine(sessionId, text); } },
        warn: log
      })
    : undefined;

  const vonageAudioBridge =
    providerConfig.vonageAudioConnectorEnabled === true
      ? new VonageAudioBridge({
          controller,
          warn: log,
          ...(providerConfig.vonageAudioConnectorWsUrl
            ? {
                publicWsBaseUrl: providerConfig.vonageAudioConnectorWsUrl,
                connectRoomStream: (input) =>
                  providersModule.connectVonageAudioStream(providerConfig, input.vonageSessionId, {
                    wsUri: input.wsUri,
                    audioRate: input.audioRate,
                    headers: input.headers,
                  }),
                disconnectRoomStream: (callId) =>
                  providersModule.disconnectVonageAudioStream(providerConfig, callId),
              }
            : {}),
        })
      : undefined;

  const app = createArbioStationServer({
    controller,
    allowedOrigins: config.allowedOrigins,
    allowedHosts: config.allowedHosts,
    warn: log,
    ...(central ? { central } : {}),
    ...(vonageAudioBridge ? { vonageAudioBridge } : {})
  });

  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(config.port, config.host, () => resolve());
  });
  const caps = providers.capabilities;
  log(`listening on http://${config.host}:${config.port}`);
  log(`configured (not live-validated): voice=${caps.voice} transcription=${caps.transcription} translation=${caps.translation} supervisor=${caps.supervisor} vonage=${caps.vonage}`);
  log(`voice pipeline: ${providerConfig.voicePipeline === 'gradium' ? 'Gradium STT -> Gemini Flash -> Gradium TTS (feature-flagged)' : 'Gemini Live (default)'}`);
  if (vonageAudioBridge) log('vonage audio connector bridge: enabled (/api/vonage/audio/:sessionId; 24kHz/16kHz bidirectional PCM16)');
  log(`human interpretation: ${HUMAN_INTERPRETATION} only`);
  log(central
    ? 'guest turns: forwarded to the central conversations API (the only authority); voice keeps no tickets'
    : 'guest turns: NOT forwarded (ARBIO_API_URL unset). Voice never files problems itself; set ARBIO_API_URL.');
  if (recorder) log(`RECORD_SESSIONS=true: local session audio/transcripts are written under ${recorder.root}`);

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log(`${signal} received; closing sessions' provider streams`);
    const force = setTimeout(() => process.exit(1), 8_000);
    force.unref();
    app.close().finally(() => recorder?.close()).then(() => process.exit(0), () => process.exit(1));
  };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
}

main().catch(error => {
  // Only our own configuration errors are echoed; other messages could contain provider detail.
  const detail = error instanceof ConfigError ? error.message : 'see HOST/PORT/WEB_ORIGIN/DATA_DIR configuration';
  log(`failed to start: ${detail}`);
  process.exit(1);
});
