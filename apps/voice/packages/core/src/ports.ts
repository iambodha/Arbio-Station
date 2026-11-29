import type {
  ContextRepository, Language, ProviderCallbacks, ProviderHealth, Role, SupervisorInput, SupervisorResult,
  TranscriptionConnection, TranslationConnection, VoiceConnection, VoiceToolRequest, VoiceToolResult
} from '@arbio-station/voice-contracts';

/**
 * Provider functions with configuration already bound. The server builds this from the
 * frozen `@arbio-station/providers` exports; tests inject fakes. Core never sees API keys.
 */
export interface ProviderPort {
  /** Presence of configuration only — never proof of live API success. */
  capabilities: { voice: boolean; transcription: boolean; translation: boolean; supervisor: boolean; vonage: boolean };
  health(): ProviderHealth[];
  connectVoice(language: Language, modeEpoch: number, callbacks: ProviderCallbacks): Promise<VoiceConnection>;
  connectTranscription(options: { language: Language; role: 'guest' | 'human'; participantId: string; modeEpoch: number }, callbacks: ProviderCallbacks): Promise<TranscriptionConnection>;
  connectTranslation(options: { sourceLanguage: Language; targetLanguage: Language; sourceRole: 'guest' | 'human'; participantId: string; modeEpoch: number }, callbacks: ProviderCallbacks): Promise<TranslationConnection>;
  supervise(input: SupervisorInput): Promise<SupervisorResult>;
  createRoom(): Promise<{ sessionId: string }>;
  createRoomToken(sessionId: string, role: Role): Promise<string>;
  vonageApplicationId?: string;
}

export interface ContextPort {
  repository: ContextRepository;
  /** Production voice delegates all interpretation and guidance to the central API. */
  centralAuthority?: boolean;
  /** Deterministic, labelled local fallback; never presented as a live LLM. */
  buildLocalGuidance(input: SupervisorInput): SupervisorResult;
  /**
   * Code guard for every text that reaches a model (Gemini Live and the supervisor: typed text,
   * guidance, context, tool results, restored transcripts) and every model output written to the
   * transcript. Must withhold door, key-box and backup codes. Absent: text passes unchanged.
   */
  guardModelText?: (sessionId: string, text: string) => string;
  /** Optional read-only / draft voice tool executor (5 Gemini Live tools). */
  executeVoiceTool?: (input: {
    sessionId: string;
    unitId: string;
    reservationId?: string;
    request: VoiceToolRequest;
  }) => Promise<VoiceToolResult>;
}
