import { join } from 'node:path';
import * as contextModule from '@arbio-station/context';
import * as providersModule from '@arbio-station/providers';
import { JsonFilePersistence, SessionController } from '@arbio-station/core';
import { createArbioStationServer } from './app';
import { ConfigError, HUMAN_INTERPRETATION, loadServerConfig, providerConfigFrom, readVonagePrivateKey } from './config';
import { recordingEnabled, SessionRecorder } from './recorder';
import { bindContext, bindProviders } from './wiring';

/**
 * Boots the local API on loopback. Environment is already loaded by the Node/tsx
 * `--env-file-if-exists` flag; this process never opens dotenv files. Only the optional
 * Vonage private key is read, from the operator-configured path, and never logged.
 */
const log = (message: string): void => { console.log(`[arbio-station-server] ${message}`); };

async function main(): Promise<void> {
  const config = loadServerConfig(process.env);
  const providerConfig = providerConfigFrom(process.env, config, readVonagePrivateKey(config.vonagePrivateKeyPath));
  const providers = bindProviders(providersModule, providerConfig);
  const contextOptions: { dataDir: string; qontextApiKey?: string; qontextApiUrl?: string } = { dataDir: join(config.dataDir, 'context') };
  if (providerConfig.qontextApiKey) contextOptions.qontextApiKey = providerConfig.qontextApiKey;
  if (providerConfig.qontextApiUrl) contextOptions.qontextApiUrl = providerConfig.qontextApiUrl;
  const context = await bindContext(contextModule, contextOptions);

  const recorder = recordingEnabled(process.env) ? new SessionRecorder({ dataDir: config.dataDir, log, warn: log }) : null;
  const controller = new SessionController({
    providers, context, unitId: config.unitId, webOrigin: config.webOrigin,
    persistence: new JsonFilePersistence(config.dataDir, { debounceMs: 250, warn: log }), warn: log,
    ...(recorder ? { sessionProviders: (id: string) => recorder.providersFor(id, providers) } : {})
  });
  recorder?.attach(controller);
  controller.startSweeper();
  const app = createArbioStationServer({ controller, allowedOrigins: config.allowedOrigins, allowedHosts: config.allowedHosts, warn: log });

  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(config.port, config.host, () => resolve());
  });
  const caps = providers.capabilities;
  log(`listening on http://${config.host}:${config.port}`);
  log(`configured (not live-validated): voice=${caps.voice} transcription=${caps.transcription} translation=${caps.translation} supervisor=${caps.supervisor} vonage=${caps.vonage}`);
  log(`human interpretation: ${HUMAN_INTERPRETATION} only`);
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
