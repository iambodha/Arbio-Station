import type {
  ContextRepository, Language, ProviderCallbacks, ProviderConfig, ProviderHealth, Role, SupervisorInput, SupervisorResult,
  TranscriptionConnection, TranslationConnection, VoiceConnection
} from '@arbio-station/voice-contracts';
import type { ContextPort, ProviderPort } from '@arbio-station/core';
import { capabilitiesFrom } from './config';

/** Structural view of the frozen `@arbio-station/providers` exports. */
export interface ProvidersModule {
  getProviderHealth(config: ProviderConfig): ProviderHealth[];
  connectVoice(config: ProviderConfig, language: Language, modeEpoch: number, callbacks: ProviderCallbacks): Promise<VoiceConnection>;
  connectTranscription(config: ProviderConfig, options: { language: Language; role: 'guest' | 'human'; participantId: string; modeEpoch: number }, callbacks: ProviderCallbacks): Promise<TranscriptionConnection>;
  connectTranslation(config: ProviderConfig, options: { sourceLanguage: Language; targetLanguage: Language; sourceRole: 'guest' | 'human'; participantId: string; modeEpoch: number }, callbacks: ProviderCallbacks): Promise<TranslationConnection>;
  supervise(config: ProviderConfig, input: SupervisorInput): Promise<SupervisorResult>;
  createVonageRoom(config: ProviderConfig): Promise<{ sessionId: string }>;
  createVonageToken(config: ProviderConfig, sessionId: string, role: Role): Promise<string>;
}

/** Structural view of the frozen `@arbio-station/context` exports. */
export interface ContextModule {
  createContextRepository(options?: { dataDir?: string; qontextApiKey?: string; qontextApiUrl?: string }): Promise<ContextRepository>;
  buildLocalGuidance(input: SupervisorInput): SupervisorResult;
}

/** Binds provider config once; core and the HTTP layer never see API keys. */
export function bindProviders(module: ProvidersModule, config: ProviderConfig): ProviderPort {
  const port: ProviderPort = {
    capabilities: capabilitiesFrom(config),
    health: () => {
      try { return module.getProviderHealth(config).map(h => ({ ...h })); } catch { return []; }
    },
    connectVoice: (language, modeEpoch, callbacks) => module.connectVoice(config, language, modeEpoch, callbacks),
    connectTranscription: (options, callbacks) => module.connectTranscription(config, options, callbacks),
    connectTranslation: (options, callbacks) => module.connectTranslation(config, options, callbacks),
    supervise: input => module.supervise(config, input),
    createRoom: () => module.createVonageRoom(config),
    createRoomToken: (sessionId, role) => module.createVonageToken(config, sessionId, role)
  };
  if (config.vonageApplicationId) port.vonageApplicationId = config.vonageApplicationId;
  return port;
}

export async function bindContext(module: ContextModule, options: { dataDir: string; qontextApiKey?: string; qontextApiUrl?: string }): Promise<ContextPort> {
  const repository = await module.createContextRepository(options);
  return { repository, buildLocalGuidance: input => module.buildLocalGuidance(input) };
}
