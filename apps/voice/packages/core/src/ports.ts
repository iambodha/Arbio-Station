import type {
  ContextRepository, Language, ProviderCallbacks, ProviderHealth, Role, SupervisorInput, SupervisorResult,
  TranscriptionConnection, TranslationConnection, VoiceConnection, VoiceToolRequest, VoiceToolResult
} from '@arbio-station/voice-protocol';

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
  /** Guest-scoped apartment facts (search gets the session id; no verified guest → no facts). */
  repository: ContextRepository;
  /**
   * Code guard for everything sent to a model (Gemini Live and the supervisor): tool results,
   * context, guidance, typed text and restored transcripts. Must withhold door, key-box and
   * backup codes. Applied to every string; absent means text passes unchanged (tests only).
   */
  guardModelText?: (sessionId: string, text: string) => string;
  /** Voice tool executor (stay, guide, tickets, confirm-before-ticket, concierge). */
  executeVoiceTool?: (input: {
    sessionId: string;
    unitId: string;
    reservationId?: string;
    request: VoiceToolRequest;
  }) => Promise<VoiceToolResult>;
}
