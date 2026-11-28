import { join } from 'node:path';
import * as contextModule from '@arbio-station/context';
import * as providersModule from '@arbio-station/providers';
import { JsonFilePersistence, SessionController, type ContextPort } from '@arbio-station/core';
import { createArbioStationServer } from './app';
import { ConfigError, HUMAN_INTERPRETATION, loadServerConfig, providerConfigFrom, readVonagePrivateKey } from './config';
import { recordingEnabled, SessionRecorder } from './recorder';
import { createV2TOrchestrator } from './v2t';
import { bridgeConfigFromEnv, createArbioBridge } from './arbio/bridge';
import { redactCodes } from './arbio/codeGuard';
import { bindContext, bindProviders } from './wiring';

/**
 * Boots the local API on loopback. Environment is already loaded by the Node/tsx
 * `--env-file-if-exists` flag; this process never opens dotenv files. Only the optional
 * Vonage private key is read, from the operator-configured path, and never logged.
 */
/** Every log line passes the code guard: no access/backup code is ever logged. */
const log = (message: string): void => { console.log(`[arbio-station-server] ${redactCodes(message)}`); };

async function main(): Promise<void> {
  const config = loadServerConfig(process.env);
  const providerConfig = providerConfigFrom(process.env, config, readVonagePrivateKey(config.vonagePrivateKeyPath));
  const providers = bindProviders(providersModule, providerConfig);
  const contextOptions: { dataDir: string; qontextApiKey?: string; qontextApiUrl?: string } = { dataDir: join(config.dataDir, 'context') };
  if (providerConfig.qontextApiKey) contextOptions.qontextApiKey = providerConfig.qontextApiKey;
  if (providerConfig.qontextApiUrl) contextOptions.qontextApiUrl = providerConfig.qontextApiUrl;
  const baseContext = await bindContext(contextModule, contextOptions);
  // ARBIO_API_URL + INTAKE_WEBHOOK_SECRET set → the Arbio API is the system of record.
  // Unset → labelled local demo (in-process v2t-tickets store), as before.
  const bridgeConfig = bridgeConfigFromEnv(process.env);
  const arbioBridge = bridgeConfig ? createArbioBridge(bridgeConfig) : undefined;
  const v2t = createV2TOrchestrator({
    dataDir: config.dataDir,
    ...(arbioBridge ? { arbioBridge } : {}),
    ...(config.arbioDataDir ? { arbioDataDir: config.arbioDataDir } : {}),
    providerConfig,
    ...(config.ticketingApiUrl ? { ticketingApiUrl: config.ticketingApiUrl } : {}),
    ...(config.ticketingApiToken ? { ticketingApiToken: config.ticketingApiToken } : {}),
    repository: baseContext.repository,
    warn: log
  });
  const repositoryWithArbioFallback: typeof baseContext.repository = {
    list: unitId => baseContext.repository.list(unitId),
    ingestPdf: (bytes, input) => baseContext.repository.ingestPdf(bytes, input),
    approve: (id, unitId, disclosure) =>
      disclosure !== undefined
        ? baseContext.repository.approve(id, unitId, disclosure)
        : baseContext.repository.approve(id, unitId),
    search: async (query, unitId) => {
      const repoHits = await baseContext.repository.search(query, unitId);
      if (repoHits.length > 0) return repoHits;
      return v2t.searchGuestHouseExcerpts(unitId, query);
    }
  };
  const context: ContextPort = {
    ...baseContext,
    repository: repositoryWithArbioFallback,
    ...(config.voiceExtendedTools ? { executeVoiceTool: input => v2t.executeVoiceTool(input) } : {})
  };

  const recorder = recordingEnabled(process.env) ? new SessionRecorder({ dataDir: config.dataDir, log, warn: log }) : null;
  const controller = new SessionController({
    providers, context, unitId: config.unitId, webOrigin: config.webOrigin,
    persistence: new JsonFilePersistence(config.dataDir, { debounceMs: 250, warn: log }), warn: log,
    ...(recorder ? { sessionProviders: (id: string) => recorder.providersFor(id, providers) } : {})
  });
  recorder?.attach(controller);
  controller.startSweeper();
  const app = createArbioStationServer({
    controller,
    allowedOrigins: config.allowedOrigins,
    allowedHosts: config.allowedHosts,
    warn: log,
    v2t
  });
  v2t.setBroadcasters({
    onDraftChanged: (sessionId, draft) => app.hub.caseDraft(sessionId, draft),
    onTicketStatusChanged: (sessionId, tickets) => app.hub.ticketStatus(sessionId, tickets),
    onTraceStep: (sessionId, step) => app.hub.trace(sessionId, step),
    // Tell the guest, in their chat, that a real ticket exists (the text path otherwise only
    // has fixed templates such as "I cannot confirm that…").
    onArbioTicket: (sessionId, ticketId) => {
      const record = controller.store.get(sessionId);
      if (!record) return;
      const text: Record<string, string> = {
        en: `I've reported this to the Arbio team (ticket ${ticketId}). You'll see updates under Issues.`,
        de: `Ich habe das an das Arbio-Team gemeldet (Ticket ${ticketId}). Updates sehen Sie unter Probleme.`,
        fr: `J'ai transmis cela à l'équipe Arbio (ticket ${ticketId}). Vous verrez les mises à jour sous Problèmes.`
      };
      try {
        controller.store.appendTranscript(sessionId, {
          participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: record.language,
          text: text[record.language] ?? text.en!, sourceIds: [], delivery: 'generated', recipient: 'guest',
          provider: 'arbio-intake', modeEpoch: record.modeEpoch, final: true
        });
      } catch { /* session ended meanwhile */ }
    }
  });

  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(config.port, config.host, () => resolve());
  });
  const caps = providers.capabilities;
  log(`listening on http://${config.host}:${config.port}`);
  log(`configured (not live-validated): voice=${caps.voice} transcription=${caps.transcription} translation=${caps.translation} supervisor=${caps.supervisor} vonage=${caps.vonage}`);
  log(`human interpretation: ${HUMAN_INTERPRETATION} only`);
  log(arbioBridge
    ? 'tickets: Arbio API is the system of record (signed intake); local v2t store is a draft mirror only'
    : 'tickets: LOCAL DEMO (ARBIO_API_URL unset): in-process v2t-tickets store, not the system of record');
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
