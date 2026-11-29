/**
 * Public-web concierge tools: search_public_web, inspect_public_page, pin_guest_card.
 * The only location context is the guest's own unit (city, address) from `GET /guest/stay`; no
 * staff-scope data (children, pets, trip purpose) and no hard-coded neighbourhoods. Queries are
 * scrubbed of private tokens before they leave.
 */
import { createHash } from 'node:crypto';
import type { GuestStay } from '@arbio-station/api-client';
import { extractPublicPage, safePublicHttpUrl, searchPublicWeb, type PublicPageExtractOptions, type PublicWebSearchOptions } from '@arbio-station/context';
import type { ScreenCard, ScreenCardCategory, SourceReference, VoiceToolResult } from '@arbio-station/voice-protocol';

export interface ConciergeDeps {
  tavilyApiKey?: string;
  search?: (config: { apiKey: string }, query: string, options?: PublicWebSearchOptions) => Promise<SourceReference[]>;
  extract?: (config: { apiKey: string }, url: string, options?: PublicPageExtractOptions) => Promise<SourceReference[]>;
}

type ConciergeCategory = 'weather' | 'places' | 'events' | 'transit' | 'practical' | 'general';
const CATEGORIES = new Set<ConciergeCategory>(['weather', 'places', 'events', 'transit', 'practical', 'general']);
const CARD_CATEGORIES = new Set<ScreenCardCategory>(['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house']);

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

const result = (status: VoiceToolResult['status'], message: string, extra: Partial<VoiceToolResult> = {}): VoiceToolResult =>
  ({ status, retryable: false, message, ...extra });

function inferCategory(query: string): ConciergeCategory {
  const q = query.toLowerCase();
  if (/\b(weather|wetter|météo|meteo|tempo|temperature|temperatur|température|rain|regen|pluie|pioggia|snow|schnee|forecast|vorhersage|previsioni|umbrella|degrees|grad)\b/iu.test(q)) return 'weather';
  if (/\b(event|events|christmas\s*market|weihnachtsmarkt|concert|konzert|concerto|exhibition|ausstellung|mostra|festival|flea\s*market|flohmarkt|tonight|weekend|heute\s*abend|wochenende|stasera)\b/iu.test(q)) return 'events';
  if (/\b(train|tram|u-?bahn|s-?bahn|bus|subway|metro|airport|flughafen|aéroport|aeroporto|station|bahnhof|stazione|transit|transport|strike|streik|sciopero)\b/iu.test(q)) return 'transit';
  if (/\b(pharmacy|apotheke|pharmacie|farmacia|supermarket|supermarkt|supermercato|grocery|doctor|arzt|medico|hospital|krankenhaus|ospedale|luggage|gepäck|locker|atm|laundromat)\b/iu.test(q)) return 'practical';
  if (/\b(cafe|café|coffee|kaffee|bakery|bäckerei|restaurant|ristorante|food|eat|dinner|lunch|breakfast|frühstück|brunch|bar|park|playground|museum|gallery|walk|things\s*to\s*do|nearby|recommend)\b/iu.test(q)) return 'places';
  return 'general';
}

/** Removes anything private before a query leaves: emails, ids, links, secrets, long numbers. */
export function scrubPublicQuery(raw: string): string {
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, '')
    .replace(/\b(?:rsv|unt|slc|sml|bld|prp|ses|tkt)[-_][a-z0-9_-]+\b/giu, '')
    .replace(/https?:\/\/\S+/giu, '')
    // A secret word takes the value after it along (e.g. "door code 4711").
    .replace(/\b(?:password|passwort|passphrase|passwd|pwd|api[- ]?key|access[- ]?token|secret|codes?|codice|pin)\b\S*(?:\s*(?:is|ist|est|è|:|=)?\s*[\w-]*\d[\w-]*)?/giu, '')
    .replace(/\b(?:booking|reservation|confirmation)\s+(?:id|code|number|reference)\b/giu, '')
    .replace(/\b\d{5,}\b/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tavily's country hint from the unit's IANA time zone (only where it is unambiguous). */
function countryFor(timeZone: string | undefined): string | undefined {
  const map: Record<string, string> = {
    'Europe/Berlin': 'germany', 'Europe/Vienna': 'austria', 'Europe/Zurich': 'switzerland', 'Europe/Paris': 'france',
    'Europe/Rome': 'italy', 'Europe/Madrid': 'spain', 'Europe/Lisbon': 'portugal', 'Europe/Amsterdam': 'netherlands',
    'Europe/London': 'united kingdom', 'Europe/Prague': 'czech republic', 'Europe/Budapest': 'hungary'
  };
  return timeZone ? map[timeZone] : undefined;
}

export function createConcierge(deps: ConciergeDeps) {
  const search = deps.search ?? searchPublicWeb;
  const extract = deps.extract ?? extractPublicPage;

  async function searchWeb(args: Record<string, unknown>, stay: GuestStay | null): Promise<VoiceToolResult> {
    const rawQuery = typeof args.query === 'string' ? args.query.trim() : '';
    if (!rawQuery) return result('error', 'Public web search query cannot be empty.');
    if (!deps.tavilyApiKey) return result('not_found', 'Live web search is not available; do not guess local details, hours or weather.', { sources: [] });
    const rawCategory = typeof args.category === 'string' ? args.category : '';
    const category: ConciergeCategory = CATEGORIES.has(rawCategory as ConciergeCategory) ? (rawCategory as ConciergeCategory) : inferCategory(rawQuery);
    const query = scrubPublicQuery(rawQuery);
    if (!query) return result('error', 'The query contained only private or invalid words; ask with a public topic.');
    const city = stay?.unit.city?.trim() || '';
    // The street, never the house number: enough to find "nearby" without pinpointing the flat.
    const street = (stay?.unit.address ?? '').split(',')[0]?.replace(/\d+[a-z]?\b/giu, '').trim() ?? '';
    const area = [street, city].filter(Boolean).join(', ');
    const mentionsPlace = city && query.toLowerCase().includes(city.toLowerCase());
    let contextual = query;
    if (!mentionsPlace && area) {
      contextual = category === 'weather' ? `${query} in ${city || area} today`
        : category === 'events' ? `${query} in ${city || area}`
        : `${query} near ${area}`;
    }
    contextual = contextual.slice(0, 300).trim();
    const country = countryFor(stay?.unit.timeZone);
    const options: PublicWebSearchOptions = {
      searchDepth: 'fast', chunksPerSource: 3, maxResults: 5, timeoutMs: 3_200, useCache: true,
      ...(country ? { country } : {}),
      ...(category === 'weather' ? { timeRange: 'day' as const } : {}),
      ...(category === 'events' ? { timeRange: 'week' as const } : {})
    };
    let found: SourceReference[];
    try {
      found = await search({ apiKey: deps.tavilyApiKey }, contextual, options);
    } catch {
      return result('error', 'Live web search is unavailable right now; do not guess local details.', { sources: [] });
    }
    if (found.length === 0) return result('not_found', 'No live web results; say you could not find it.', { sources: [] });
    const label = city || 'nearby';
    const titles: Record<ConciergeCategory, string> = {
      weather: `Weather · ${label}`, places: `Nearby picks · ${label}`, events: `What's on · ${label}`,
      transit: `Transit · ${label}`, practical: `Local info · ${label}`, general: `Local lookup · ${label}`
    };
    const primary = found[0]!;
    const card: ScreenCard = {
      id: `card-concierge-${category}`,
      kind: 'source',
      category: category === 'general' ? 'places' : category,
      title: clip(titles[category], 110),
      body: clip(primary.excerpt, 320),
      items: found.slice(0, 3).map(source => clip(`${source.title}: ${source.excerpt}`, 200)),
      sourceIds: found.slice(0, 3).map(source => source.id),
      ...(primary.url ? { url: primary.url } : {})
    };
    return result('ok', 'Live web results found. Answer briefly, say the details are on the guest screen, and do not promise hours or availability beyond the sources.', {
      data: {
        area: label,
        category,
        queryUsed: contextual,
        topResults: found.slice(0, 4).map(source => ({
          title: source.title, excerpt: clip(source.excerpt, 280),
          ...(source.url ? { url: source.url } : {}), ...(source.publishedAt ? { publishedAt: source.publishedAt } : {})
        }))
      },
      sources: found,
      cards: [card]
    });
  }

  async function inspectPage(args: Record<string, unknown>): Promise<VoiceToolResult> {
    const url = typeof args.url === 'string' ? safePublicHttpUrl(args.url.trim()) : undefined;
    if (!url) return result('error', 'Please provide a valid public http(s) URL to inspect.');
    if (!deps.tavilyApiKey) return result('not_found', 'Page inspection is not available; do not guess the page contents.', { sources: [] });
    const focus = typeof args.focus === 'string' ? scrubPublicQuery(args.focus).slice(0, 220) : '';
    let extracted: SourceReference[];
    try {
      extracted = await extract({ apiKey: deps.tavilyApiKey }, url, { ...(focus ? { focusQuery: focus } : {}), chunksPerSource: 3, timeoutMs: 3_400, useCache: true });
    } catch {
      return result('error', 'Could not read that web page right now; do not guess its contents.', { sources: [] });
    }
    const primary = extracted[0];
    if (!primary) return result('not_found', 'Could not extract readable text from that page.', { sources: [] });
    return result('ok', 'Extracted live page content.', {
      sources: extracted,
      cards: [{
        id: `card-extract-${createHash('sha256').update(url).digest('hex').slice(0, 12)}`,
        kind: 'source', category: 'places', title: clip(primary.title, 110), body: clip(primary.excerpt, 360), sourceIds: [primary.id], url
      }]
    });
  }

  function pinCard(args: Record<string, unknown>): VoiceToolResult {
    const title = typeof args.title === 'string' ? clip(args.title, 110) : '';
    const body = typeof args.body === 'string' ? clip(args.body, 420) : '';
    if (!title || !body) return result('error', 'Both title and body are required to pin a guest card.');
    const rawCategory = typeof args.category === 'string' ? args.category : '';
    const category: ScreenCardCategory = CARD_CATEGORIES.has(rawCategory as ScreenCardCategory) ? (rawCategory as ScreenCardCategory) : 'itinerary';
    const items = (Array.isArray(args.items) ? args.items : [])
      .filter((item): item is string => typeof item === 'string')
      .map(item => clip(item, 200)).filter(Boolean).slice(0, 6);
    const url = typeof args.url === 'string' ? safePublicHttpUrl(args.url.trim()) : undefined;
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'plan';
    const card: ScreenCard = {
      id: `card-pin-${category}-${slug}`,
      kind: category === 'itinerary' || category === 'action' || category === 'transit' ? 'instruction' : 'source',
      category, title, body, sourceIds: [],
      ...(items.length > 0 ? { items } : {}),
      ...(url ? { url } : {})
    };
    return result('ok', 'Pinned the card on the guest screen.', { data: { cardId: card.id, title, itemCount: items.length }, cards: [card] });
  }

  return { searchWeb, inspectPage, pinCard, enabled: Boolean(deps.tavilyApiKey) };
}

export type Concierge = ReturnType<typeof createConcierge>;
