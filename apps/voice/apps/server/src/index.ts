import * as providersModule from '@arbio-station/providers';
import { JsonFilePersistence, SessionController } from '@arbio-station/core';
import { createArbioStationServer } from './app';
import { createArbioApi } from './arbio/api';
import { redactCodes } from './arbio/codeGuard';
import { ConfigError, HUMAN_INTERPRETATION, loadServerConfig, providerConfigFrom, readVonagePrivateKey } from './config';
import { recordingEnabled, SessionRecorder } from './recorder';
import { createVoiceServices } from './services';
import { bindProviders } from './wiring';

/**
 * Boots the voice server. Environment is already loaded by the Node/tsx `--env-file-if-exists`
 * flag; this process never opens dotenv files. Only the optional Vonage private key is read, from
 * the operator-configured path, and never logged.
 */
/** Every log line passes the code guard: no access/backup code is ever logged. */
const log = (message: string): void => { console.log(`[arbio-station-voice] ${redactCodes(message)}`); };

/** Placeholder until the API names the unit: every session gets its unit from `GET /guest/stay`. */
const UNASSIGNED_UNIT = 'unassigned';

async function main(): Promise<void> {
  const config = loadServerConfig(process.env);
  const providerConfig = providerConfigFrom(process.env, config, readVonagePrivateKey(config.vonagePrivateKeyPath));
  const providers = bindProviders(providersModule, providerConfig);
  const api = config.arbioApiUrl && config.intakeSecret ? createArbioApi({ baseUrl: config.arbioApiUrl, intakeSecret: config.intakeSecret }) : null;
  const services = createVoiceServices({
    api,
    outboxDir: config.outboxDir,
    ...(providerConfig.tavilyApiKey ? { tavilyApiKey: providerConfig.tavilyApiKey } : {}),
    ...(config.grantSecret ? { grantSecret: config.grantSecret } : {}),
    warn: log
  });

  const recorder = recordingEnabled(process.env)
    ? new SessionRecorder({ dataDir: config.dataDir, log, warn: log, redact: (sessionId, text) => services.guard.forStorage(sessionId, text) })
    : null;
  const controller = new SessionController({
    providers, context: services.context, unitId: UNASSIGNED_UNIT, webOrigin: config.webOrigin,
    persistence: new JsonFilePersistence(config.dataDir, { debounceMs: 250, warn: log }), warn: log,
    ...(recorder ? { sessionProviders: (id: string) => recorder.providersFor(id, providers) } : {})
  });
  services.attach(controller);
  recorder?.attach(controller);
  controller.startSweeper();
  const app = createArbioStationServer({
    controller,
    services,
    allowedOrigins: config.allowedOrigins,
    allowedHosts: config.allowedHosts,
    warn: log
  });

  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(config.port, config.host, () => resolve());
  });
  const caps = providers.capabilities;
  log(`listening on http://${config.host}:${config.port} (browsers reach it at ${config.webOrigin}/voice)`);
  log(`configured (not live-validated): voice=${caps.voice} transcription=${caps.transcription} translation=${caps.translation} supervisor=${caps.supervisor} vonage=${caps.vonage} web-search=${Boolean(providerConfig.tavilyApiKey)}`);
  log(`human interpretation: ${HUMAN_INTERPRETATION} only`);
  log(api
    ? `Arbio API: ${config.arbioApiUrl} (guest reads with the session's guest token; signed intake through the outbox, ${services.outbox.size()} item(s) pending)`
    : 'Arbio API: NOT CONFIGURED (ARBIO_API_URL unset). Guest sessions are refused until it is set.');
  if (!config.grantSecret) log('VOICE_GRANT_SECRET unset: staff cannot join or take over sessions.');
  if (!caps.voice) log('GOOGLE_API_KEY unset: the voice assistant is unavailable and says so to guests.');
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
  const detail = error instanceof ConfigError ? error.message : 'see HOST/PORT/WEB_ORIGIN/DATA_DIR/ARBIO_API_URL configuration';
  log(`failed to start: ${detail}`);
  process.exit(1);
});
