import { randomUUID } from 'node:crypto';
import type {
  ContextRepository,
  Language,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  Role,
  ScreenCard,
  ScreenCardCategory,
  SourceReference,
  SupervisorInput,
  SupervisorResult,
  TranscriptionConnection,
  TranslationConnection,
  VoiceConnection,
  VoiceToolRequest,
  VoiceToolResult
} from '@arbio-station/voice-contracts';
import type { ContextPort, ProviderPort } from '@arbio-station/core';
import type {
  PublicPageExtractOptions,
  PublicWebSearchOptions,
  UnitPublicProfile
} from '@arbio-station/context';
import { redactCodes } from './arbio/codeGuard';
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

/** Structural view of `@arbio-station/context` exports used by server wiring. */
export interface ContextModule {
  createContextRepository(options?: { dataDir?: string; qontextApiKey?: string; qontextApiUrl?: string }): Promise<ContextRepository>;
  buildLocalGuidance(input: SupervisorInput): SupervisorResult;
  getUnitPublicProfile?(unitId: string): UnitPublicProfile | undefined;
  safePublicHttpUrl?(rawUrl: string): string | undefined;
  searchPublicWeb?(
    config: { apiKey: string },
    query: string,
    options?: PublicWebSearchOptions
  ): Promise<SourceReference[]>;
  extractPublicPage?(
    config: { apiKey: string },
    rawUrl: string,
    options?: PublicPageExtractOptions
  ): Promise<SourceReference[]>;
}

export interface BindContextOptions {
  dataDir: string;
  qontextApiKey?: string;
  qontextApiUrl?: string;
  voiceExtendedTools?: boolean;
  tavilyApiKey?: string;
  resolveStayStatus?: (input: {
    sessionId: string;
    unitId: string;
    reservationId?: string;
  }) => Promise<Record<string, unknown> | null>;
}

const VALID_CARD_CATEGORIES = new Set<ScreenCardCategory>([
  'weather',
  'places',
  'events',
  'transit',
  'practical',
  'itinerary',
  'action',
  'house'
]);

function scrubPublicQuery(raw: string): string {
  return redactCodes(raw)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '')
    .replace(/\b(?:rsv|unt|slc|sml)-[a-f0-9]{8,}\b/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b(?:password|passphrase|passwd|pwd|api[- ]?key|access[- ]?token|secret)\b/gi, '')
    .replace(/\b(?:booking|reservation|confirmation)\s+(?:id|code|number|reference)\b/gi, '')
    .replace(/\b\d{9,}\b/g, '')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
}

function inferCardCategory(rawCategory: unknown, query: string): ScreenCardCategory {
  if (typeof rawCategory === 'string' && VALID_CARD_CATEGORIES.has(rawCategory as ScreenCardCategory)) {
    return rawCategory as ScreenCardCategory;
  }
  const lower = query.toLowerCase();
  if (/\b(?:weather|rain|forecast|temperature|sunny|snow|wind|wetter|météo|meteo)\b/.test(lower)) return 'weather';
  if (/\b(?:train|u-bahn|s-bahn|tram|bus|station|airport|transit|hauptbahnhof|westbahnhof)\b/.test(lower)) return 'transit';
  if (/\b(?:concert|exhibition|event|museum|festival|theatre|opera|tonight)\b/.test(lower)) return 'events';
  if (/\b(?:pharmacy|apotheke|supermarket|grocery|atm|luggage|hospital|doctor|laundromat)\b/.test(lower)) return 'practical';
  return 'places';
}

function anchorQueryToUnit(query: string, profile: UnitPublicProfile | undefined): string {
  if (!profile) return query;
  const lower = query.toLowerCase();
  const cityLower = profile.city.toLowerCase();
  const hasCity =
    lower.includes(cityLower) ||
    (cityLower === 'wien' && lower.includes('vienna')) ||
    lower.includes(profile.neighborhood.toLowerCase()) ||
    lower.includes(profile.zipCode);
  if (hasCity) return query;
  const suffix = `${profile.neighborhood} ${profile.zipCode} ${profile.city}`;
  return `${query} near ${suffix}`.slice(0, 340);
}

function sanitizeStayStatusPayload(
  stay: Record<string, unknown> | null,
  profile: UnitPublicProfile | undefined,
  unitId: string
): Record<string, unknown> | null {
  if (!stay && !profile) return null;
  const propObj = typeof stay?.['property'] === 'object' && stay['property'] !== null
    ? (stay['property'] as Record<string, unknown>)
    : null;
  const unitObj = typeof stay?.['unit'] === 'object' && stay['unit'] !== null
    ? (stay['unit'] as Record<string, unknown>)
    : null;
  const wifiObj = typeof stay?.['wifi'] === 'object' && stay['wifi'] !== null
    ? (stay['wifi'] as Record<string, unknown>)
    : null;

  // Never include raw Wi-Fi passwords, door codes, or guest PII in voice tool payloads.
  return {
    unitId,
    propertyName: typeof propObj?.['name'] === 'string' ? propObj['name'] : profile?.propertyName ?? null,
    city: typeof propObj?.['city'] === 'string' ? propObj['city'] : profile?.city ?? null,
    unitName: typeof unitObj?.['name'] === 'string' ? unitObj['name'] : profile?.unitName ?? null,
    floorInfo: typeof unitObj?.['floorInfo'] === 'string' ? unitObj['floorInfo'] : null,
    stage: typeof stay?.['stage'] === 'string' ? stay['stage'] : 'in_stay',
    checkIn: typeof stay?.['checkIn'] === 'string' ? stay['checkIn'] : profile?.checkInTime ?? '15:00',
    checkOut: typeof stay?.['checkOut'] === 'string' ? stay['checkOut'] : profile?.checkOutTime ?? null,
    wifiConfigured: Boolean(wifiObj?.['ssid']),
    wifiNetworkName: typeof wifiObj?.['ssid'] === 'string' ? wifiObj['ssid'] : null,
    credentialsLocation: 'Stay & access in the Arbio app'
  };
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

export async function bindContext(module: ContextModule, options: BindContextOptions): Promise<ContextPort> {
  const repository = await module.createContextRepository({
    dataDir: options.dataDir,
    ...(options.qontextApiKey ? { qontextApiKey: options.qontextApiKey } : {}),
    ...(options.qontextApiUrl ? { qontextApiUrl: options.qontextApiUrl } : {})
  });

  const executeVoiceTool = options.voiceExtendedTools
    ? async (input: {
        sessionId: string;
        unitId: string;
        reservationId?: string;
        request: VoiceToolRequest;
      }): Promise<VoiceToolResult> => {
        const { name, args } = input.request;
        const profile = module.getUnitPublicProfile?.(input.unitId);

        if (name === 'get_unit_context' || name === 'get_house_context') {
          const query = typeof args['query'] === 'string' ? args['query'].trim().slice(0, 400) : '';
          if (!query) {
            return { status: 'error', retryable: false, message: 'Missing house context query.' };
          }
          try {
            const found = await repository.search(query, input.unitId);
            const speakable = found
              .filter(src => src.unitId === input.unitId && src.kind === 'house' && src.maySpeak)
              .slice(0, 6)
              .map(src => ({ ...src, excerpt: redactCodes(src.excerpt) }));
            if (speakable.length === 0) {
              return {
                status: 'not_found',
                retryable: false,
                message: 'No approved house context matched that question for this apartment.',
                sources: []
              };
            }
            const displayable = speakable.filter(src => src.mayDisplay);
            const cards: ScreenCard[] = displayable.length > 0
              ? [{
                  id: `card_${randomUUID()}`,
                  kind: 'source',
                  category: 'house',
                  title: displayable[0]!.title.slice(0, 140),
                  body: displayable[0]!.excerpt.slice(0, 500),
                  sourceIds: displayable.map(src => src.id)
                }]
              : [];
            return {
              status: 'ok',
              retryable: false,
              message: `${speakable.length} approved apartment source(s) found.`,
              data: {
                unitId: input.unitId,
                ...(profile
                  ? {
                      unitName: profile.unitName,
                      propertyName: profile.propertyName,
                      city: profile.city,
                      neighborhood: profile.neighborhood,
                      checkOutTime: profile.checkOutTime
                    }
                  : {})
              },
              sources: speakable,
              ...(cards.length > 0 ? { cards } : {})
            };
          } catch {
            return { status: 'error', retryable: false, message: 'House context lookup is temporarily unavailable.' };
          }
        }

        if (name === 'get_stay_status') {
          try {
            const rawStay = options.resolveStayStatus
              ? await options.resolveStayStatus({
                  sessionId: input.sessionId,
                  unitId: input.unitId,
                  ...(input.reservationId ? { reservationId: input.reservationId } : {})
                })
              : null;
            const sanitized = sanitizeStayStatusPayload(rawStay, profile, input.unitId);
            if (!sanitized) {
              return {
                status: 'not_found',
                retryable: false,
                message: 'Stay status details are not available for an unverified session.'
              };
            }
            return {
              status: 'ok',
              retryable: false,
              message: 'Current guest stay details retrieved (sensitive codes omitted; direct guest to Stay & access).',
              data: sanitized
            };
          } catch {
            return { status: 'error', retryable: false, message: 'Stay status lookup failed.' };
          }
        }

        if (name === 'search_public_web') {
          if (!options.tavilyApiKey || !module.searchPublicWeb) {
            return {
              status: 'error',
              retryable: false,
              message: 'Live public web lookup is not configured on this voice server.'
            };
          }
          const rawQuery = typeof args['query'] === 'string' ? args['query'] : '';
          const scrubbed = scrubPublicQuery(rawQuery);
          if (!scrubbed) {
            return { status: 'error', retryable: false, message: 'Public web query was empty or contained private data.' };
          }
          const category = inferCardCategory(args['category'], scrubbed);
          const anchoredQuery = anchorQueryToUnit(scrubbed, profile);
          try {
            const references = await module.searchPublicWeb(
              { apiKey: options.tavilyApiKey },
              anchoredQuery,
              {
                searchDepth: 'fast',
                maxResults: 5,
                timeoutMs: 3_200,
                useCache: true,
                ...(category === 'events' ? { timeRange: 'week' } : {}),
                ...(profile?.tavilyCountry ? { country: profile.tavilyCountry } : {})
              }
            );
            if (references.length === 0) {
              return {
                status: 'not_found',
                retryable: false,
                message: 'No verified public web results matched that search.',
                sources: []
              };
            }
            const top = references.slice(0, 4);
            const card: ScreenCard = {
              id: `card_${randomUUID()}`,
              kind: 'source',
              category,
              title: top[0]!.title.slice(0, 140),
              body: top[0]!.excerpt.slice(0, 500),
              sourceIds: top.map(ref => ref.id),
              ...(top[0]!.url ? { url: top[0]!.url } : {}),
              items: top.map(ref => `${ref.title}: ${ref.excerpt}`.slice(0, 220))
            };
            return {
              status: 'ok',
              retryable: false,
              message: `Found ${references.length} public web result(s).`,
              data: {
                query: anchoredQuery,
                category,
                ...(profile ? { city: profile.city, neighborhood: profile.neighborhood } : {})
              },
              sources: references.slice(0, 5),
              cards: [card]
            };
          } catch {
            return { status: 'error', retryable: false, message: 'Public web search failed or timed out.' };
          }
        }

        if (name === 'inspect_public_page') {
          if (!options.tavilyApiKey || !module.extractPublicPage) {
            return {
              status: 'error',
              retryable: false,
              message: 'Public page inspection is not configured on this voice server.'
            };
          }
          const rawUrl = typeof args['url'] === 'string' ? args['url'].trim() : '';
          const safeUrl = module.safePublicHttpUrl ? module.safePublicHttpUrl(rawUrl) : (/^https?:\/\//i.test(rawUrl) ? rawUrl : undefined);
          if (!safeUrl) {
            return { status: 'error', retryable: false, message: 'URL must be a safe public http(s) address.' };
          }
          const rawFocus = typeof args['focus'] === 'string' ? scrubPublicQuery(args['focus']) : undefined;
          try {
            const extracted = await module.extractPublicPage(
              { apiKey: options.tavilyApiKey },
              safeUrl,
              {
                timeoutMs: 3_400,
                useCache: true,
                ...(rawFocus ? { focusQuery: rawFocus } : {})
              }
            );
            if (extracted.length === 0) {
              return {
                status: 'not_found',
                retryable: false,
                message: 'Could not extract readable public details from that page.',
                sources: []
              };
            }
            const first = extracted[0]!;
            const card: ScreenCard = {
              id: `card_${randomUUID()}`,
              kind: 'source',
              category: 'practical',
              title: first.title.slice(0, 140),
              body: first.excerpt.slice(0, 500),
              sourceIds: extracted.map(ref => ref.id),
              ...(first.url ? { url: first.url } : {})
            };
            return {
              status: 'ok',
              retryable: false,
              message: 'Extracted public page details.',
              sources: extracted.slice(0, 3),
              cards: [card]
            };
          } catch {
            return { status: 'error', retryable: false, message: 'Public page inspection failed or timed out.' };
          }
        }

        if (name === 'pin_guest_card') {
          const title = typeof args['title'] === 'string' ? redactCodes(args['title']).trim().slice(0, 140) : '';
          const body = typeof args['body'] === 'string' ? redactCodes(args['body']).trim().slice(0, 700) : '';
          if (!title || !body) {
            return { status: 'error', retryable: false, message: 'Card title and body are required.' };
          }
          const category = typeof args['category'] === 'string' && VALID_CARD_CATEGORIES.has(args['category'] as ScreenCardCategory)
            ? (args['category'] as ScreenCardCategory)
            : 'places';
          const rawItems = Array.isArray(args['items']) ? args['items'] : [];
          const items = rawItems
            .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
            .map(item => redactCodes(item).trim().slice(0, 220))
            .slice(0, 6);
          const rawUrl = typeof args['url'] === 'string' ? args['url'].trim() : '';
          const safeUrl = rawUrl
            ? (module.safePublicHttpUrl ? module.safePublicHttpUrl(rawUrl) : (/^https?:\/\//i.test(rawUrl) ? rawUrl : undefined))
            : undefined;
          const card: ScreenCard = {
            id: `card_${randomUUID()}`,
            kind: 'instruction',
            category,
            title,
            body,
            sourceIds: [],
            ...(items.length > 0 ? { items } : {}),
            ...(safeUrl ? { url: safeUrl } : {})
          };
          return {
            status: 'ok',
            retryable: false,
            message: 'Pinned companion card to the guest screen.',
            cards: [card]
          };
        }

        return { status: 'error', retryable: false, message: `Unsupported voice tool: ${name}` };
      }
    : undefined;

  return {
    repository,
    buildLocalGuidance: input => module.buildLocalGuidance(input),
    ...(executeVoiceTool ? { executeVoiceTool } : {})
  };
}
