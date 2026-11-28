import type { z } from 'zod';
import type {
  BuildingOccupancy,
  CaseCategory,
  CaseIntakePayload,
  CaseScope,
  ConflictWarning,
  PlaybookEntry,
  Team,
  TriageProvenance,
  UrgencyLevel,
  UrgencyModifier,
  caseChannelSchema,
  caseFactSchema,
  guestImpactSchema,
  reporterSchema,
  resolvabilitySchema,
  sentimentSchema,
} from '@arbio-station/voice-contracts';

export type CaseLanguage = 'en' | 'de' | 'fr' | 'it';
export type CaseChannel = z.infer<typeof caseChannelSchema>;
export type CaseReporter = z.infer<typeof reporterSchema>;
export type CaseFact = z.infer<typeof caseFactSchema>;
export type GuestImpact = z.infer<typeof guestImpactSchema>;
export type Sentiment = z.infer<typeof sentimentSchema>;
export type Resolvability = z.infer<typeof resolvabilitySchema>;

export type SystemOneBackendMode = 'auto' | 'systemone-http' | 'gemini-fast' | 'deterministic';
export type ResolvedSystemOneBackend = Exclude<SystemOneBackendMode, 'auto'>;

export interface GeminiGenerateContentResponseLike {
  text?: string;
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
      }>;
    };
  }>;
}

export type GeminiGenerateContentFn = (params: {
  apiKey: string;
  model: string;
  contents: unknown;
  config: Record<string, unknown>;
}) => Promise<GeminiGenerateContentResponseLike>;

export interface SystemOneConfig {
  /** Backend selection: 'auto' chooses systemone-http -> gemini-fast -> deterministic. */
  backend?: SystemOneBackendMode;
  /** Base URL for local/remote OpenJev, Laya, Kev, or TypeSafe Jev HTTP server (e.g. http://127.0.0.1:8091). */
  systemOneUrl?: string;
  /** Optional bearer token for systemone-http backend. Never logged or echoed. */
  systemOneApiKey?: string;
  /** Optional model name hint forwarded to systemone-http (e.g. convaiinnovations/laya-multilingual or alanhuangya/OpenJev-1.7B). */
  systemOneModel?: string;
  /** Google Gemini API key for gemini-fast / extractor / photo analysis. Never logged or echoed. */
  googleApiKey?: string;
  /** Primary fast Gemini decision model (default: 'gemini-3.1-flash-lite'). */
  decisionModel?: string;
  /** Optional fallback Gemini decision model (e.g. 'gemini-3.5-flash'). */
  fallbackDecisionModel?: string;
  /** Optional Gemini model for structured case synthesis & photo observation. */
  extractorModel?: string;
  /** Set false to prohibit live remote/LLM network calls even when API keys are present. */
  allowLiveCalls?: boolean;
  /** Timeout for systemone-http POST /v1/systemone (default: 3500ms). */
  httpTimeoutMs?: number;
  /** Timeout for gemini-fast batch call (default: 4500ms). */
  geminiTimeoutMs?: number;
  /** Timeout for case extractor / vision calls (default: 7000ms). */
  extractorTimeoutMs?: number;
  /** Dependency-injected fetch implementation (for testing). */
  fetchImpl?: typeof fetch;
  /** Dependency-injected Gemini generateContent implementation (for testing). */
  generateContentImpl?: GeminiGenerateContentFn;
}

export interface SystemOneChoiceInput<T extends string = string> {
  id: string;
  question: string;
  context: string;
  options: readonly T[];
}

export interface SystemOneScoreInput {
  id: string;
  question: string;
  context: string;
}

export interface SystemOneNoulInput {
  id: string;
  question: string;
  context: string;
}

export interface SystemOneChoiceQuery<T extends string = string> extends SystemOneChoiceInput<T> {
  kind: 'choice';
}

export interface SystemOneScoreQuery extends SystemOneScoreInput {
  kind: 'score';
}

export interface SystemOneNoulQuery extends SystemOneNoulInput {
  kind: 'noul';
}

export type SystemOneQuery = SystemOneChoiceQuery | SystemOneScoreQuery | SystemOneNoulQuery;

export interface SystemOneDecision<T> {
  id: string;
  value: T;
  confidence: number;
  rationale?: string;
  latencyMs: number;
  provenance: TriageProvenance;
}

export interface SystemOneBatchResult {
  decisions: Record<string, SystemOneDecision<unknown>>;
  latencyMs: number;
  provenance: TriageProvenance;
}

export interface SystemOneClient {
  readonly resolvedBackend: ResolvedSystemOneBackend;
  choice<T extends string>(input: SystemOneChoiceInput<T>): Promise<SystemOneDecision<T>>;
  score(input: SystemOneScoreInput): Promise<SystemOneDecision<number>>;
  noul(input: SystemOneNoulInput): Promise<SystemOneDecision<boolean>>;
  evaluateBatch(queries: readonly SystemOneQuery[]): Promise<SystemOneBatchResult>;
}

export const BABY_TEAM_KEYS = [
  'property-management',
  'cleaning',
  'maintenance',
  'owner-relations',
  'central-ops',
  'guest-experience',
  'finops',
  'building-management',
] as const;

export type BabyTeamKey = (typeof BABY_TEAM_KEYS)[number];

export interface OnCallShiftInfo {
  owner?: string;
  shiftStatus: 'on-duty' | 'on-call' | 'off-shift' | 'unknown';
  note?: string;
}

export interface TranscriptTurn {
  id?: string;
  speaker: 'guest' | 'arbio-station' | 'staff' | 'neighbour' | 'owner' | 'cleaner' | 'system' | 'human';
  text: string;
  timestamp?: string;
  photoId?: string;
}

export interface CasePhotoInput {
  id: string;
  caption: string;
  aiObservation?: string;
  mimeType?: string;
  base64Data?: string;
}

export interface TriageContext {
  buildingOccupancy?: BuildingOccupancy;
  conflictWarnings?: ConflictWarning[];
  ownerId?: string;
  ownerName?: string;
  /** Staff-private! Never leaked to guest-facing outputs. */
  ownerEmail?: string;
  /** Staff-private! Never leaked to guest-facing outputs. */
  ownerPhone?: string;
  /** Staff-private! Cost threshold requiring owner approval before work. */
  ownerApprovalThresholdEur?: number;
  /** Staff-private! Owner requires explicit consent prior to any work/vendor dispatch. */
  ownerRequiresApprovalBeforeWork?: boolean;
  /** Staff-private! Estimated repair/vendor cost quote in EUR. */
  estimatedCostEur?: number;
  onCallByTeam?: Partial<Record<Team, OnCallShiftInfo>>;
  playbooks?: PlaybookEntry[];
  situationId?: string;
  sourceSummary?: string;
  staySummary?: string;
  nextCheckInIso?: string;
  stayCheckOutIso?: string;
  propertyName?: string;
  buildingName?: string;
  /** Staff-private! Internal notes / precedents / lock battery info. Never leaked to guests. */
  staffNotes?: string[];
  evidenceRefs?: string[];
}

export interface TriagePipelineInput {
  idempotencyKey?: string;
  caseId?: string;
  sessionId?: string;
  unitId: string;
  reservationId?: string;
  city: string;
  language: CaseLanguage;
  channel: CaseChannel;
  reporter: CaseReporter;
  transcript: TranscriptTurn[];
  facts?: CaseFact[];
  attemptedSteps?: string[];
  photos?: CasePhotoInput[];
  localTimeIso: string;
  context?: TriageContext;
}

export interface TriageResult {
  category: SystemOneDecision<CaseCategory>;
  scope: SystemOneDecision<CaseScope>;
  guestImpact: SystemOneDecision<GuestImpact>;
  sentiment: SystemOneDecision<Sentiment>;
  resolvability: SystemOneDecision<Resolvability>;
  baseUrgency: SystemOneDecision<UrgencyLevel>;
  modifiers: Record<UrgencyModifier, SystemOneDecision<boolean>>;
  activeModifiers: UrgencyModifier[];
  teamTriggers: Record<BabyTeamKey, SystemOneDecision<boolean>>;
  activeTeams: BabyTeamKey[];
  minConfidence: number;
  needsHumanTriage: boolean;
  provenance: TriageProvenance;
  latencyMs: number;
}

export interface PhotoAnalysisInput {
  id: string;
  caption: string;
  mimeType?: string;
  base64Data?: string;
  existingObservation?: string;
  unitContext?: string;
}

export interface PhotoAnalysisResult {
  id: string;
  caption: string;
  /** Strictly staff-facing visual observation; never presented to guests as a diagnosis. */
  aiObservation: string;
  staffFacingOnly: true;
  provenance: TriageProvenance;
}

export interface TriagePipeline {
  readonly systemOne: SystemOneClient;
  run(input: TriagePipelineInput): Promise<CaseIntakePayload>;
  triageOnly(input: TriagePipelineInput): Promise<TriageResult>;
  analyzePhoto(input: PhotoAnalysisInput): Promise<PhotoAnalysisResult>;
}
