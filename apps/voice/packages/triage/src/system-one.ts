import { GoogleGenAI, type GenerateContentConfig } from '@google/genai';
import { z } from 'zod';
import type { TriageProvenance } from '@arbio-station/voice-contracts';
import type {
  GeminiGenerateContentFn,
  GeminiGenerateContentResponseLike,
  ResolvedSystemOneBackend,
  SystemOneBatchResult,
  SystemOneChoiceInput,
  SystemOneClient,
  SystemOneConfig,
  SystemOneDecision,
  SystemOneNoulInput,
  SystemOneQuery,
  SystemOneScoreInput,
} from './types.js';

export const DEFAULT_DECISION_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_HTTP_TIMEOUT_MS = 3_500;
export const DEFAULT_GEMINI_TIMEOUT_MS = 4_500;
export const MAX_SYSTEMONE_HTTP_RESPONSE_BYTES = 256 * 1024;

function nonEmpty(value: string | undefined | null): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1] ? match[1].trim() : trimmed;
}

export function extractNonThoughtGeminiText(response: GeminiGenerateContentResponseLike): string {
  const parts = response.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts
      .filter((part) => part.thought !== true && typeof part.text === 'string')
      .map((part) => part.text ?? '')
      .join('')
      .trim();
  }
  return typeof response.text === 'string' ? response.text.trim() : '';
}

/** Strips any configured secret/API key before attaching error context to provenance notes. */
export function sanitizeProviderNote(
  err: unknown,
  secrets: readonly (string | undefined)[],
  fallback: string
): string {
  let msg = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  if (!msg || !msg.trim()) msg = fallback;
  for (const secret of secrets) {
    if (nonEmpty(secret)) {
      const trimmed = secret.trim();
      if (trimmed.length >= 6) {
        msg = msg.split(trimmed).join('[REDACTED]');
      }
    }
  }
  // Redact generic bearer/key-like patterns as extra precaution
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  msg = msg.replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED]');
  return msg.replace(/\s+/g, ' ').trim().slice(0, 220);
}

export function resolveSystemOneBackend(config?: SystemOneConfig): ResolvedSystemOneBackend {
  const requested = config?.backend ?? 'auto';
  const liveAllowed = config?.allowLiveCalls !== false;

  if (requested === 'deterministic') {
    return 'deterministic';
  }
  if (requested === 'systemone-http') {
    return nonEmpty(config?.systemOneUrl) && liveAllowed ? 'systemone-http' : 'deterministic';
  }
  if (requested === 'gemini-fast') {
    const hasCustomGen = typeof config?.generateContentImpl === 'function';
    return (nonEmpty(config?.googleApiKey) || hasCustomGen) && liveAllowed
      ? 'gemini-fast'
      : 'deterministic';
  }

  // 'auto': systemone-http -> gemini-fast -> deterministic
  if (nonEmpty(config?.systemOneUrl) && liveAllowed) {
    return 'systemone-http';
  }
  if (nonEmpty(config?.googleApiKey) && liveAllowed) {
    return 'gemini-fast';
  }
  return 'deterministic';
}

// ---- Structured context parsing for deterministic System-1 engine ----

interface ParsedTriageContext {
  fullText: string;
  bodyText: string;
  bodyLower: string;
  meta: Record<string, string>;
}

function parseTriageContext(context: string): ParsedTriageContext {
  const normalized = context.replace(/\r\n/g, '\n');
  const marker = '\n[META]\n';
  const trailingMarker = '\n[META]';
  const lastMarkerIdx = normalized.lastIndexOf(marker);
  const trailingIdx = normalized.endsWith(trailingMarker)
    ? normalized.length - trailingMarker.length
    : -1;

  let bodyText = normalized;
  let metaSection = '';

  if (trailingIdx > lastMarkerIdx) {
    bodyText = normalized.slice(0, trailingIdx);
    metaSection = '';
  } else if (lastMarkerIdx >= 0) {
    bodyText = normalized.slice(0, lastMarkerIdx);
    metaSection = normalized.slice(lastMarkerIdx + marker.length);
  } else if (normalized.startsWith('[META]\n')) {
    bodyText = '';
    metaSection = normalized.slice('[META]\n'.length);
  } else if (normalized === '[META]') {
    bodyText = '';
    metaSection = '';
  }

  const meta: Record<string, string> = {};
  if (metaSection) {
    for (const rawLine of metaSection.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('[')) continue;
      const eq = line.indexOf('=');
      if (eq > 0) {
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        meta[key] = val;
      }
    }
  }

  return {
    fullText: context,
    bodyText,
    bodyLower: bodyText.toLowerCase(),
    meta,
  };
}

function matchesAny(text: string, patterns: readonly RegExp[]): number {
  let hits = 0;
  for (const re of patterns) {
    if (re.test(text)) hits += 1;
  }
  return hits;
}

function parseLocalHour(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const m = /T(\d{2}):(\d{2})/.exec(iso);
  if (!m?.[1]) return undefined;
  const hour = Number.parseInt(m[1], 10);
  return Number.isFinite(hour) ? hour : undefined;
}

function parseLocalMonth(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const m = /^\d{4}-(\d{2})-\d{2}/.exec(iso);
  if (!m?.[1]) return undefined;
  const month = Number.parseInt(m[1], 10);
  return Number.isFinite(month) ? month : undefined;
}

function hoursBetween(isoA: string | undefined, isoB: string | undefined): number | undefined {
  if (!isoA || !isoB) return undefined;
  const a = Date.parse(isoA);
  const b = Date.parse(isoB);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
  return (b - a) / 3_600_000;
}

function parseMetaNumber(meta: Record<string, string>, key: string): number | undefined {
  const raw = meta[key];
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseMetaBool(meta: Record<string, string>, key: string): boolean | undefined {
  const raw = meta[key]?.toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

// ---- Multilingual Pattern Tables (EN / DE / FR / IT) ----

const SAFETY_EMERGENCY_PATTERNS = [
  /\b(gas\s*smell|smell\s+of\s+gas|gasgeruch|odeur\s+de\s+gaz|odore\s+di\s+gas)\b/i,
  /\b(fire|flames|smoke\s+(?:in|coming|smell)|burning\s+smell|brandgeruch|rauch\b|incendie|fuoco)\b/i,
  /\b(carbon\s+monoxide|kohlenmonoxid|injured|injury|bleeding|ambulance|call\s*112|verletzt|notarzt)\b/i,
];

const SMOKE_ALARM_CHIRP_PATTERNS = [
  /\b(smoke\s*alarm|smoke\s*detector|rauchmelder|détecteur\s+de\s+fumée|rilevatore\s+di\s+fumo)\b/i,
  /\b(chirp(?:ing)?|beep(?:ing)?|piep(?:t|sen)|bip(?:e|per))\b/i,
];

const PEST_PATTERNS = [
  /\b(bed\s*-?\s*bugs?|bettwanzen|wanzen|punaises?\s+de\s+lit|cimici\s+dei\s+letti)\b/i,
  /\b(cockroach(?:es)?|kakerlake(?:n)?|cafards?|blatte|mice|mouse|rat(?:s)?|mäuse|ungeziefer|schädling|pest(?:s)?)\b/i,
  /\b(bites?\s+(?:on|all\s+over)|stiche|mattress\s+bugs)\b/i,
];

const ACCESS_PATTERNS = [
  /\b(locked\s+out|can(?:'|’)?t\s+get\s+in|cannot\s+(?:get\s+in|enter|open)|standing\s+outside|ausgesperrt|komme\s+nicht\s+rein|enfermé\s+dehors|chiuso\s+fuori)\b/i,
  /\b(door\s*code|access\s*code|keypad|key\s*box|keybox|smart\s*lock|türcode|zugangscode|schlüsselbox|türschloss|code\s+(?:de\s+la\s+)?porte|serrure|codice\s+porta)\b/i,
];

const WATER_LEAK_PATTERNS = [
  /\b(water\s+leak|leaking|leak\s+under|dripping|flooding|burst\s+pipe|water\s+(?:on|all\s+over|spreading\s+across)\s+the\s+floor|puddle)\b/i,
  /\b(wasserschaden|wasser\s+läuft|tropft|leck|rohrbruch|überschwemmung|fuite\s+d'?eau|inondation|perdita\s+d'?acqua|allagamento)\b/i,
];

const HEATING_HOT_WATER_PATTERNS = [
  /\b(heating|radiator|boiler|thermostat|hot\s+water|no\s+hot\s+water|cold\s+water\s+only|freezing|no\s+heat|vaillant|f\.?28|f\.?22)\b/i,
  /\b(heizung|heizkörper|therme|warmwasser|kein\s+warmwasser|eiskalt|kalt\s+in\s+der\s+wohnung|heizungspumpe)\b/i,
  /\b(chauffage|radiateur|chaudière|eau\s+chaude|riscaldamento|termosifone|caldaia|acqua\s+calda)\b/i,
  /\b(heating\s+pump|shower.*(?:cold|no\s+hot\s+water|not\s+working|broken|won't\s+work)|dusche.*(?:kalt|kaputt|defekt|funktioniert\s+nicht)|douche.*(?:froide|cassée)|doccia.*(?:fredda|rotta))\b/i,
];

const ELECTRICITY_PATTERNS = [
  /\b(power\s+out(?:age)?|blackout|no\s+electricity|no\s+power|breaker\s+tripped|fuse\s+blown|sparks?\s+from\s+socket)\b/i,
  /\b(stromausfall|kein\s+strom|sicherung\s+raus|fi-schalter|panne\s+de\s+courant|disjoncteur|manca\s+la\s+corrente|salvavita)\b/i,
];

const NOISE_PATTERNS = [
  /\b(noise\s+complaint|loud\s+(?:music|party|guests?)|shouting|quiet\s+hours|neighbour\s+complains?|neighbor\s+complains?)\b/i,
  /\b(lärm|ruhestörung|laute\s+musik|party\s+in\s+der\s+wohnung|nachbar|nachtruhe|bruit|tapage|voisin|rumore|musica\s+alta|vicino)\b/i,
];

const CLEANLINESS_PATTERNS = [
  /\b(not\s+clean(?:ed)?|dirty|unclean|filthy|disgusting|hair\s+(?:in|around)\s+the\s+(?:shower|drain)|unmade\s+bed|stains?\s+on|mould|mold|smells?\s+bad)\b/i,
  /\b(used\s+towels|bin\s+full|full\s+bin|cleaning\s+team|sent\s+this\s+to\s+cleaning|touch-?up\s+clean)\b/i,
  /\b(nicht\s+geputzt|dreckig|schmutzig|haare\s+in\s+der\s+dusche|schimmel|pas\s+nettoyé|sale|moisissure|sporco|non\s+pulito|muffa)\b/i,
];

const BOOKING_PATTERNS = [
  /\b(double\s*-?\s*book(?:ed|ing)|overbook(?:ed|ing)|someone\s+else\s+is\s+(?:in|staying\s+in)\s+the\s+apartment|already\s+occupied\s+by\s+another\s+guest|doppelbuchung|überbucht|surréservation|doppia\s+prenotazione)\b/i,
  /\b(late\s+check\s*-?\s*out|leave\s+later|early\s+check\s*-?\s*in|extend\s+(?:our|my|the)\s+stay|extra\s+night)\b/i,
  /\b(später\s+auschecken|late\s+checkout|früher\s+einchecken|verlänger(?:n|ung)|départ\s+tardif|check-out\s+tardivo)\b/i,
];

const BILLING_PATTERNS = [
  /\b(overcharged|double\s+charged|wrong\s+charge|invoice|receipt|security\s+deposit|refund\s+request|billing\s+error)\b/i,
  /\b(rechnung|kaution|doppelt\s+abgebucht|erstattung|facture|remboursement|fattura|rimborso)\b/i,
];

const INTERNET_OUTAGE_PATTERNS = [
  /\b(wi-?fi|wlan|internet|router|tv|television|fernseher|télé)\b.*\b(down|not\s+working|no\s+connection|outage|red\s+light|offline|dead|broken|funktioniert\s+nicht|störung|kaputt|ne\s+marche\s+pas|non\s+funziona)\b/i,
  /\b(no\s+(?:internet|wi-?fi|wlan)|internet\s+is\s+(?:down|out|dead)|provider\s+outage|isp\s+outage|kein\s+(?:internet|wlan)|pas\s+d'internet|niente\s+internet)\b/i,
];

const WIFI_INFO_ONLY_PATTERNS = [
  /\b(what(?:'|’)?s\s+the\s+(?:wi-?fi|wlan)\s+password|(?:wi-?fi|wlan)\s+(?:password|details|login)|wie\s+ist\s+das\s+wlan\s*passwort|mot\s+de\s+passe\s+wifi|password\s+del\s+wifi)\b/i,
];

const INFO_CONFIRMED_RESOLVED_PATTERNS = [
  /\b(got\s+it,?\s*works|works\s+now|that\s+worked|all\s+good\s+now|funktioniert\s+jetzt|klappt,?\s*danke|ça\s+marche|funziona,?\s*grazie)\b/i,
];

const APPLIANCE_PATTERNS = [
  /\b(coffee\s+machine|espresso|kettle|toaster|dishwasher|washing\s+machine|dryer|oven|stove|fridge|refrigerator|microwave|air\s*con(?:ditioning)?|a\/c)\b.*\b(dead|broken|not\s+working|won'?t\s+(?:turn|start|work)|error|kaputt|defekt|ne\s+marche\s+pas|non\s+funziona)\b/i,
  /\b(kaffeemaschine|wasserkocher|geschirrspüler|waschmaschine|ofen|herd|kühlschrank|mikrowelle|klimaanlage|machine\s+à\s+café|lave-vaisselle|lavatrice)\b/i,
  /\b(shower\s*(?:head|mixer|valve|broken)|drain\s*(?:clogged|blocked)|toilet\s*(?:flush|broken|clogged)|dusche\s*(?:kaputt|defekt|verstopft))\b/i,
];

const SUPPLIES_PATTERNS = [
  /\b(missing\s+(?:towels|toilet\s+paper|soap|shampoo|sheets|pillows)|no\s+towels|need\s+extra\s+(?:towels|blankets|pillows)|handtücher\s+fehlen|toilettenpapier|serviettes|asciugamani)\b/i,
];

const BUILDING_SCOPE_PATTERNS = [
  /\b(whole\s+building|entire\s+building|building-?wide|building\s+heating|central\s+heating\s+pump|heating\s+pump\s+swap|hausverwaltung|building\s+management)\b/i,
  /\b(vorderhaus|hinterhaus|treppenhaus|stairwell|elevator|lift|aufzug|main\s+entrance\s+gate|house\s+heating\s+system|hausanlage|heizungspumpe|mehrere\s+wohnungen\s+im\s+haus|tout\s+l'immeuble|intero\s+edificio)\b/i,
];

const SUPPLIER_SCOPE_PATTERNS = [
  /\b(same\s+(?:internet\s+)?provider|isp\s+outage|internet\s+provider|check\s+with\s+the\s+provider|telekom|vodafone|pyur|o2\s+outage|provider\s+outage|two\s+apartments\s+on\s+the\s+same\s+provider|anbieterstörung|störung\s+beim\s+anbieter)\b/i,
];

const VULNERABLE_PATTERNS = [
  /\b(baby|infant|toddler|newborn|\d+\s*-?\s*month\s*-?\s*old|\d+\s*-?\s*year\s*-?\s*old\s+(?:child|toddler|kid)|pregnant|elderly|senior\s+guest|wheelchair|medical\s+(?:need|condition|device)|insulin|oxygen)\b/i,
  /\b(kleinkind|säugling|schwanger|ältere\s+person|rollstuhl|bébé|nourrisson|enceinte|neonato|anziano)\b/i,
];

const GUEST_OUTSIDE_PATTERNS = [
  /\b(locked\s+out|standing\s+outside|outside\s+the\s+(?:street\s+)?door|in\s+the\s+(?:rain|cold|hallway|street)|can(?:'|’)?t\s+get\s+in|cannot\s+enter|ausgesperrt|stehe\s+draußen|vor\s+der\s+tür|bloqué\s+dehors|chiuso\s+fuori)\b/i,
];

const PROPERTY_DAMAGE_PATTERNS = [
  /\b(water\s+(?:is\s+)?spreading|spreading\s+across|floor\s+below|ceiling\s+dripping|flooding|burst\s+pipe|water\s+near\s+electrics|into\s+the\s+floorboards|structural\s+damage|wasserschaden|läuft\s+durch\s+die\s+decke|überschwemmung|dégât\s+des\s+eaux)\b/i,
];

const REVIEW_RISK_PATTERNS = [
  /\b(review|1-?\s*star|one\s+star|rating|airbnb\s+support|booking\.com\s+(?:support|complaint)|dispute|compensation|unacceptable|disgusting|bewertung|beschwerde|avis\s+négatif|recensione\s+negativa)\b/i,
];

const REPEAT_ISSUE_PATTERNS = [
  /\b(again|second\s+time|third\s+time|happened\s+before|already\s+(?:reported|complained)|still\s+broken|repeat\s+issue|schon\s+wieder|erneut|zum\s+zweiten\s+mal|encore\s+une\s+fois|di\s+nuovo)\b/i,
];

const STAY_ENDING_SOON_PATTERNS = [
  /\b(leaving\s+tomorrow|check(?:ing)?\s+out\s+(?:tomorrow|today)|last\s+night|morgen\s+abreis|letzte\s+nacht|départ\s+demain|partenza\s+domani)\b/i,
];

const LONG_STAY_PATTERNS = [
  /\b(another\s+week|for\s+(?:a\s+week|two\s+weeks|[5-9]\s+(?:days|nights)|1\d\s+(?:days|nights))|day\s+1\s+of\s+(?:[5-9]|1\d)|noch\s+eine\s+woche|langzeit)\b/i,
];

const DOUBLE_BOOKING_PATTERNS = [
  /\b(double\s*-?\s*book(?:ed|ing)|overbook(?:ed|ing)|someone\s+else\s+is\s+(?:in|staying\s+in)\s+the\s+apartment|already\s+occupied\s+by\s+another\s+guest|doppelbuchung|überbucht|surréservation|doppia\s+prenotazione)\b/i,
];

interface DeterministicInference {
  category: string;
  categoryConfidence: number;
  scope: string;
  scopeConfidence: number;
  guestImpact: string;
  impactConfidence: number;
  sentiment: string;
  sentimentConfidence: number;
  resolvability: string;
  resolvabilityConfidence: number;
  baseUrgency: 'P0' | 'P1' | 'P2' | 'P3';
  urgencyConfidence: number;
  isDoubleBooking: boolean;
  isSmokeAlarmChirpOnly: boolean;
  isWifiInfoOnly: boolean;
  isShowerOrBathroomHabit: boolean;
  hasActiveEmergency: boolean;
  hasOwnerApprovalGate: boolean;
}

function inferDomainCore(ctx: ParsedTriageContext): DeterministicInference {
  const text = ctx.bodyLower;
  const staySummaryLower = (ctx.meta['staySummary'] ?? '').toLowerCase();
  const reporter = (ctx.meta['reporter'] ?? 'guest').toLowerCase();

  const isDoubleBooking = matchesAny(text, DOUBLE_BOOKING_PATTERNS) > 0;
  const hasSafetyEmergency = matchesAny(text, SAFETY_EMERGENCY_PATTERNS) > 0;
  const hasSmokeChirp = matchesAny(text, SMOKE_ALARM_CHIRP_PATTERNS) >= 2 ||
    (/\b(smoke\s*alarm|rauchmelder)\b/i.test(text) && /\b(chirp|beep|piep|battery|batterie)\b/i.test(text));
  const isSmokeAlarmChirpOnly = hasSmokeChirp && !/\b(fire|flames|burning\s+smell|actual\s+smoke|see\s+smoke|gas\s+smell)\b/i.test(text);

  const isWifiInfoOnly =
    matchesAny(text, WIFI_INFO_ONLY_PATTERNS) > 0 &&
    matchesAny(text, INTERNET_OUTAGE_PATTERNS) === 0 &&
    (matchesAny(text, INFO_CONFIRMED_RESOLVED_PATTERNS) > 0 || !/\b(broken|down|not\s+working|error|red\s+light)\b/i.test(text));

  // Score categories with clear precedence
  const scores: Array<{ cat: string; score: number }> = [
    { cat: 'safety', score: (hasSafetyEmergency ? 10 : 0) + (hasSmokeChirp ? 7 : 0) },
    { cat: 'pests', score: matchesAny(text, PEST_PATTERNS) * 6 },
    { cat: 'access', score: matchesAny(text, ACCESS_PATTERNS) * 5.5 },
    { cat: 'water-leak', score: matchesAny(text, WATER_LEAK_PATTERNS) * 5.5 },
    { cat: 'heating-hot-water', score: matchesAny(text, HEATING_HOT_WATER_PATTERNS) * 4.5 },
    { cat: 'electricity', score: matchesAny(text, ELECTRICITY_PATTERNS) * 5.5 },
    { cat: 'booking', score: (isDoubleBooking ? 9 : 0) + matchesAny(text, BOOKING_PATTERNS) * 4.5 },
    { cat: 'noise-neighbours', score: matchesAny(text, NOISE_PATTERNS) * 4.5 + (reporter === 'neighbour' ? 3 : 0) },
    { cat: 'cleanliness', score: matchesAny(text, CLEANLINESS_PATTERNS) * 4.5 },
    { cat: 'internet-tv', score: isWifiInfoOnly ? 0 : matchesAny(text, INTERNET_OUTAGE_PATTERNS) * 5 },
    { cat: 'billing', score: matchesAny(text, BILLING_PATTERNS) * 4.5 },
    { cat: 'appliance', score: matchesAny(text, APPLIANCE_PATTERNS) * 3.5 },
    { cat: 'supplies', score: matchesAny(text, SUPPLIES_PATTERNS) * 3.5 },
    { cat: 'information', score: isWifiInfoOnly ? 8 : /\b(how\s+do\s+i|where\s+is|what\s+time|check-?out\s+time|parking|trash|garbage|müll|wo\s+ist)\b/i.test(text) ? 2.5 : 0 },
  ];

  // If shower is broken without leaking water, prefer heating-hot-water when hot water/shower unusable, else appliance
  const isShowerOrBathroomHabit =
    /\b(shower|bath(?:tub)?|dusche|douche|doccia|bathroom|badezimmer|toilet|wc)\b/i.test(text) &&
    /\b(broken|not\s+working|no\s+hot\s+water|cold\s+water|clogged|stuck|won'?t\s+(?:turn|work|drain)|kaputt|defekt|kalt|cassée|rotta)\b/i.test(text);

  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  const second = scores[1];
  const category = top && top.score > 0 ? top.cat : 'other';
  const categoryConfidence =
    category === 'other'
      ? 0.56
      : top && second && top.score - second.score >= 3
        ? 0.91
        : 0.82;

  // Scope
  let scope = 'unit';
  let scopeConfidence = 0.86;
  if (matchesAny(text, BUILDING_SCOPE_PATTERNS) > 0) {
    scope = 'building';
    scopeConfidence = 0.92;
  } else if (matchesAny(text, SUPPLIER_SCOPE_PATTERNS) > 0) {
    scope = 'supplier';
    scopeConfidence = 0.91;
  } else if (
    category === 'access' ||
    category === 'booking' ||
    category === 'billing' ||
    category === 'noise-neighbours' ||
    (category === 'cleanliness' &&
      (/\b(arrival|arrived|check\s*-?\s*in|just\s+got\s+here|used\s+towels|hair\s+in\s+the\s+shower)\b/i.test(text) ||
        /\bday\s*1\b/i.test(staySummaryLower)))
  ) {
    scope = 'reservation';
    scopeConfidence = 0.88;
  } else if (category === 'other') {
    scopeConfidence = 0.62;
  }

  // Guest impact
  let guestImpact = 'inconvenience';
  let impactConfidence = 0.84;
  if (hasSafetyEmergency) {
    guestImpact = 'safety';
    impactConfidence = 0.95;
  } else if (
    isDoubleBooking ||
    (category === 'access' && matchesAny(text, GUEST_OUTSIDE_PATTERNS) > 0) ||
    category === 'pests' ||
    category === 'electricity' ||
    (category === 'water-leak' && matchesAny(text, PROPERTY_DAMAGE_PATTERNS) > 0) ||
    (category === 'heating-hot-water' &&
      /\b(boiler|therme|f\.?28|whole\s+flat|entire\s+apartment|no\s+heating\s+at\s+all|no\s+heat\s+at\s+all|heating\s+pump|heizungspumpe)\b/i.test(text))
  ) {
    guestImpact = 'cannot-use';
    impactConfidence = 0.9;
  } else if (
    category === 'heating-hot-water' ||
    category === 'water-leak' ||
    category === 'cleanliness' ||
    isShowerOrBathroomHabit
  ) {
    guestImpact = 'partial-use';
    impactConfidence = 0.86;
  } else if (category === 'information' || (category === 'booking' && !isDoubleBooking)) {
    guestImpact = 'none';
    impactConfidence = 0.88;
  } else if (category === 'other') {
    impactConfidence = 0.6;
  }

  // Sentiment
  let sentiment = 'calm';
  let sentimentConfidence = 0.82;
  if (
    /\b(unacceptable|furious|lawyer|disgusting|worst|1-?\s*star|one\s+star|terrible|frechheit|unmöglich|anwalt|inadmissible|scandaleux|inaccettabile)\b/i.test(text)
  ) {
    sentiment = 'angry';
    sentimentConfidence = 0.9;
  } else if (
    hasSafetyEmergency ||
    isDoubleBooking ||
    category === 'pests' ||
    matchesAny(text, GUEST_OUTSIDE_PATTERNS) > 0 ||
    /\b(freezing|crying|panick|scared|desperate|stranded|help\s+us|verzweifelt|angst|panique|disperato)\b/i.test(text)
  ) {
    sentiment = 'distressed';
    sentimentConfidence = 0.87;
  } else if (
    /\b(still\s+not|doesn'?t\s+work|not\s+working|broken|dirty|cold|again|already|waiting|funktioniert\s+nicht|kaputt|kalt|dreckig|ne\s+marche\s+pas|non\s+funziona)\b/i.test(text)
  ) {
    sentiment = 'frustrated';
    sentimentConfidence = 0.84;
  } else if (/\?/.test(text) && category === 'information') {
    sentiment = matchesAny(text, INFO_CONFIRMED_RESOLVED_PATTERNS) > 0 ? 'calm' : 'curious';
    sentimentConfidence = 0.86;
  }

  // Resolvability
  let resolvability = 'on-site';
  let resolvabilityConfidence = 0.84;
  if (category === 'information' || isWifiInfoOnly) {
    resolvability = 'info-only';
    resolvabilityConfidence = 0.92;
  } else if (
    category === 'booking' ||
    category === 'billing' ||
    category === 'noise-neighbours' ||
    (category === 'access' && /\b(code|keypad|türcode|zugangscode|smart\s*lock)\b/i.test(text))
  ) {
    resolvability = 'remote-staff';
    resolvabilityConfidence = 0.87;
  } else if (
    category === 'pests' ||
    scope === 'supplier' ||
    scope === 'building' ||
    (category === 'water-leak' && /\b(leak|pipe|flood|spreading|under\s+the\s+sink|tropft|rohrbruch)\b/i.test(text)) ||
    (category === 'heating-hot-water' && /\b(boiler|therme|vaillant|f\.?28|f\.?22|pump|heizungspumpe)\b/i.test(text)) ||
    (category === 'access' && /\b(locksmith|broken\s+key|schlüsseldienst)\b/i.test(text))
  ) {
    resolvability = 'external-vendor';
    resolvabilityConfidence = 0.89;
  } else if (category === 'other') {
    resolvabilityConfidence = 0.58;
  }

  // Base urgency (before modifiers & building occupancy firewall)
  let baseUrgency: 'P0' | 'P1' | 'P2' | 'P3' = 'P2';
  let urgencyConfidence = 0.85;
  if (hasSafetyEmergency || (category === 'access' && matchesAny(text, GUEST_OUTSIDE_PATTERNS) > 0)) {
    baseUrgency = 'P0';
    urgencyConfidence = 0.93;
  } else if (
    isDoubleBooking ||
    category === 'pests' ||
    category === 'water-leak' ||
    category === 'electricity' ||
    (category === 'heating-hot-water' &&
      (/\b(boiler|therme|f\.?28|whole\s+flat|no\s+hot\s+water|heating\s+pump|heizungspumpe)\b/i.test(text) ||
        isShowerOrBathroomHabit)) ||
    (category === 'access')
  ) {
    baseUrgency = 'P1';
    urgencyConfidence = 0.88;
  } else if (
    category === 'information' ||
    (category === 'booking' && !isDoubleBooking) ||
    category === 'supplies' ||
    (category === 'appliance' && !isShowerOrBathroomHabit && matchesAny(text + ' ' + staySummaryLower, LONG_STAY_PATTERNS) === 0)
  ) {
    baseUrgency = 'P3';
    urgencyConfidence = 0.86;
  } else if (category === 'other') {
    urgencyConfidence = 0.58;
  }

  const estCost = parseMetaNumber(ctx.meta, 'estimatedCostEur');
  const threshold = parseMetaNumber(ctx.meta, 'ownerApprovalThresholdEur');
  const reqApproval = parseMetaBool(ctx.meta, 'ownerRequiresApprovalBeforeWork') === true;
  const hasOwnerApprovalGate =
    reqApproval || (estCost !== undefined && threshold !== undefined && estCost > threshold);

  return {
    category,
    categoryConfidence,
    scope,
    scopeConfidence,
    guestImpact,
    impactConfidence,
    sentiment,
    sentimentConfidence,
    resolvability,
    resolvabilityConfidence,
    baseUrgency,
    urgencyConfidence,
    isDoubleBooking,
    isSmokeAlarmChirpOnly,
    isWifiInfoOnly,
    isShowerOrBathroomHabit,
    hasActiveEmergency: hasSafetyEmergency,
    hasOwnerApprovalGate,
  };
}

function evaluateDeterministicModifier(
  modifier: string,
  ctx: ParsedTriageContext,
  core: DeterministicInference
): { value: boolean; confidence: number; rationale: string } {
  const text = ctx.bodyLower;
  const staySummaryLower = (ctx.meta['staySummary'] ?? '').toLowerCase();
  const combinedStayText = `${text} ${staySummaryLower}`;
  const localTimeIso = ctx.meta['localTimeIso'];
  const localHour = parseLocalHour(localTimeIso);
  const localMonth = parseLocalMonth(localTimeIso);

  switch (modifier) {
    case 'night-time': {
      const byClock = localHour !== undefined && (localHour >= 22 || localHour < 7);
      const byText = /\b(midnight|late\s+at\s+night|middle\s+of\s+the\s+night|23:\d{2}|0[0-5]:\d{2}|nachts|mitternacht)\b/i.test(text);
      const value = byClock || byText;
      return {
        value,
        confidence: byClock ? 0.96 : 0.88,
        rationale: value ? `Local time (${localTimeIso ?? 'night mention'}) is during quiet/night hours.` : 'Daytime local hours.',
      };
    }
    case 'cold-season': {
      const winterMonth = localMonth !== undefined && (localMonth >= 11 || localMonth <= 3);
      const coldRelevant =
        core.category === 'heating-hot-water' ||
        matchesAny(text, GUEST_OUTSIDE_PATTERNS) > 0 ||
        /\b(freezing|cold|frost|winter|heizung|kalt|froid|freddo)\b/i.test(text);
      const value = (winterMonth && coldRelevant) || (/\b(freezing|below\s+zero|frost|minus\s+\d)\b/i.test(text) && coldRelevant);
      return {
        value,
        confidence: 0.91,
        rationale: value ? 'Cold season combined with heating/cold exposure.' : 'Cold season modifier not triggered.',
      };
    }
    case 'vulnerable-guest': {
      const value = matchesAny(combinedStayText, VULNERABLE_PATTERNS) > 0;
      return {
        value,
        confidence: value ? 0.94 : 0.92,
        rationale: value ? 'Guest explicitly mentioned an infant, toddler, elderly, or medical need.' : 'No stated vulnerable guest.',
      };
    }
    case 'guest-outside': {
      const value = matchesAny(text, GUEST_OUTSIDE_PATTERNS) > 0;
      return {
        value,
        confidence: 0.93,
        rationale: value ? 'Guest is currently unable to enter the apartment.' : 'Guest is not locked outside.',
      };
    }
    case 'stay-ending-soon': {
      const hrs = hoursBetween(localTimeIso, ctx.meta['stayCheckOutIso']);
      const byTime = hrs !== undefined && hrs >= 0 && hrs <= 24;
      const byText = matchesAny(combinedStayText, STAY_ENDING_SOON_PATTERNS) > 0;
      const value = byTime || byText;
      return {
        value,
        confidence: 0.89,
        rationale: value ? 'Guest stay ends within ~24 hours.' : 'Stay is not ending immediately.',
      };
    }
    case 'long-stay-remaining': {
      const hrs = hoursBetween(localTimeIso, ctx.meta['stayCheckOutIso']);
      const byTime = hrs !== undefined && hrs >= 120;
      const byText = matchesAny(combinedStayText, LONG_STAY_PATTERNS) > 0;
      const value = byTime || byText;
      return {
        value,
        confidence: 0.87,
        rationale: value ? 'Extended stay remaining (5+ days).' : 'Not a long remaining stay.',
      };
    }
    case 'next-check-in-soon': {
      const hrs = hoursBetween(localTimeIso, ctx.meta['nextCheckInIso']);
      const byTime = hrs !== undefined && hrs >= 0 && hrs <= 24;
      const byText = /\b(next\s+guest(?:s)?\s+arriv|turnover\s+today|check-?in\s+today|anreise\s+heute)\b/i.test(text);
      const value = byTime || byText;
      return {
        value,
        confidence: byTime ? 0.95 : 0.86,
        rationale: value ? 'Next reservation check-in is within 24 hours.' : 'No imminent turnover deadline.',
      };
    }
    case 'repeat-issue': {
      const value = matchesAny(text, REPEAT_ISSUE_PATTERNS) > 0;
      return {
        value,
        confidence: 0.86,
        rationale: value ? 'Transcript indicates a recurring/repeat issue.' : 'No repeat-issue signal.',
      };
    }
    case 'property-damage-risk': {
      const value =
        matchesAny(text, PROPERTY_DAMAGE_PATTERNS) > 0 ||
        (core.category === 'water-leak' && /\b(spreading|floor|cabinet|ceiling|drip|running|läuft)\b/i.test(text));
      return {
        value,
        confidence: 0.9,
        rationale: value ? 'Active risk of property or structural damage.' : 'No property damage risk detected.',
      };
    }
    case 'guest-distressed': {
      const value = core.sentiment === 'distressed' || core.sentiment === 'angry';
      return {
        value,
        confidence: 0.87,
        rationale: value ? `Guest sentiment is ${core.sentiment}.` : 'Guest appears calm or mildly frustrated.',
      };
    }
    case 'review-risk': {
      const value =
        matchesAny(text, REVIEW_RISK_PATTERNS) > 0 ||
        core.isDoubleBooking ||
        core.category === 'pests' ||
        (core.category === 'cleanliness' && core.sentiment !== 'calm');
      return {
        value,
        confidence: 0.86,
        rationale: value ? 'Elevated review/reputation risk detected.' : 'Low review risk.',
      };
    }
    case 'building-full-no-relocation': {
      const metaFull = parseMetaBool(ctx.meta, 'buildingFullNoRelocation');
      if (metaFull !== undefined) {
        return {
          value: metaFull,
          confidence: 0.98,
          rationale: metaFull
            ? 'Structured occupancy confirms whole building is 100% occupied with zero spare units.'
            : 'Structured occupancy confirms spare room(s) exist in the same building.',
        };
      }
      const byText = /\b(building\s+is\s+(?:100%\s+)?full|no\s+(?:spare|free)\s+(?:rooms|units)|no\s+relocation\s+available|ausgebucht)\b/i.test(text);
      return {
        value: byText,
        confidence: byText ? 0.88 : 0.82,
        rationale: byText ? 'Context indicates building is full with no relocation.' : 'No building-full signal.',
      };
    }
    default:
      return { value: false, confidence: 0.75, rationale: 'Unknown modifier.' };
  }
}

function evaluateDeterministicTeam(
  team: string,
  ctx: ParsedTriageContext,
  core: DeterministicInference
): { value: boolean; confidence: number; rationale: string } {
  const text = ctx.bodyLower;
  const estCost = parseMetaNumber(ctx.meta, 'estimatedCostEur');
  const threshold = parseMetaNumber(ctx.meta, 'ownerApprovalThresholdEur');

  if (core.category === 'information' && core.resolvability === 'info-only') {
    return { value: false, confidence: 0.93, rationale: 'Pure information inquiry resolved without team dispatch.' };
  }

  switch (team) {
    case 'property-management': {
      const value =
        core.category === 'heating-hot-water' ||
        core.category === 'water-leak' ||
        core.category === 'electricity' ||
        core.category === 'pests' ||
        core.scope === 'building' ||
        core.isDoubleBooking ||
        core.isShowerOrBathroomHabit ||
        core.hasOwnerApprovalGate;
      return {
        value,
        confidence: 0.88,
        rationale: value ? 'Unit habitability, owner asset, or relocation coordination requires Property Management.' : 'No Property Management action needed.',
      };
    }
    case 'cleaning': {
      const value =
        core.category === 'cleanliness' ||
        core.category === 'supplies' ||
        core.category === 'pests' ||
        (core.category === 'appliance' && !core.isShowerOrBathroomHabit && core.baseUrgency === 'P3');
      return {
        value,
        confidence: 0.89,
        rationale: value ? 'Cleaning, linen/supplies, or post-remediation turnover support needed.' : 'No Cleaning team involvement needed.',
      };
    }
    case 'maintenance': {
      const value =
        core.category === 'heating-hot-water' ||
        core.category === 'water-leak' ||
        core.category === 'electricity' ||
        core.category === 'pests' ||
        core.isShowerOrBathroomHabit ||
        (core.category === 'safety' && core.isSmokeAlarmChirpOnly) ||
        (core.category === 'appliance' && core.baseUrgency !== 'P3') ||
        (core.category === 'access' && /\b(keypad\s+dead|no\s+light|broken\s+lock|battery|hardware)\b/i.test(text));
      return {
        value,
        confidence: 0.91,
        rationale: value ? 'On-site technical repair, inspection, or vendor dispatch required.' : 'No technical maintenance dispatch needed.',
      };
    }
    case 'owner-relations': {
      const hasDamageRisk = matchesAny(text, PROPERTY_DAMAGE_PATTERNS) > 0;
      const value =
        core.hasOwnerApprovalGate ||
        core.category === 'pests' ||
        hasDamageRisk ||
        /\b(owner\s+approval|owner\s+consent|eigentümer|frau\s+weiß|herr\s+lechner)\b/i.test(text);
      return {
        value,
        confidence: core.hasOwnerApprovalGate ? 0.97 : 0.88,
        rationale: value ? 'Owner approval threshold, pre-work consent, or property damage requires Owner Relations.' : 'No Owner Relations escalation required.',
      };
    }
    case 'central-ops': {
      const value =
        core.isDoubleBooking ||
        core.category === 'pests' ||
        core.scope === 'supplier' ||
        core.category === 'access' ||
        (core.category === 'booking' && /\b(late\s+check|extend|calendar|block|booking)\b/i.test(text)) ||
        /\b(block\s+calendar|ota|channel\s+manager|calendar\s+block|relocat)\b/i.test(text);
      return {
        value,
        confidence: 0.89,
        rationale: value ? 'Inventory, calendar blocking, OTA sync, or access/provider ops requires Central Ops.' : 'No Central Ops action required.',
      };
    }
    case 'guest-experience': {
      const reviewRisk = matchesAny(text, REVIEW_RISK_PATTERNS) > 0;
      const value =
        core.isDoubleBooking ||
        core.category === 'pests' ||
        core.category === 'cleanliness' ||
        core.category === 'noise-neighbours' ||
        core.baseUrgency === 'P0' ||
        core.baseUrgency === 'P1' ||
        reviewRisk ||
        core.sentiment === 'angry' ||
        core.sentiment === 'distressed';
      return {
        value,
        confidence: 0.88,
        rationale: value ? 'Guest communication, relocation care, or service recovery requires Guest Experience.' : 'Standard guest reply suffices.',
      };
    }
    case 'finops': {
      const largeQuote = estCost !== undefined && (threshold !== undefined ? estCost > threshold : estCost >= 500);
      const value =
        core.category === 'billing' ||
        largeQuote ||
        /\b(refund|compensation|goodwill|credit|reimburse|erstattung|remboursement|rimborso)\b/i.test(text);
      return {
        value,
        confidence: 0.88,
        rationale: value ? 'Billing, refund/goodwill review, or high-value vendor quote requires FinOps.' : 'No financial review needed.',
      };
    }
    case 'building-management': {
      const value = core.scope === 'building' || matchesAny(text, BUILDING_SCOPE_PATTERNS) > 0;
      return {
        value,
        confidence: value ? 0.94 : 0.91,
        rationale: value ? 'Building-wide infrastructure or Hausverwaltung coordination required.' : 'Issue is not building-management scoped.',
      };
    }
    default:
      return { value: false, confidence: 0.75, rationale: 'Unknown team trigger.' };
  }
}

function evaluateGenericDeterministicQuery(query: SystemOneQuery): {
  value: unknown;
  confidence: number;
  rationale: string;
} {
  const combined = `${query.question}\n${query.context}`.toLowerCase();

  if (query.kind === 'choice') {
    if (query.options.length === 0) {
      return { value: '', confidence: 0.5, rationale: 'No options provided.' };
    }
    let bestOption = query.options[0]!;
    let bestScore = -1;
    for (const option of query.options) {
      const tokens = option
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 2);
      let score = 0;
      for (const tok of tokens) {
        if (combined.includes(tok)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestOption = option;
      }
    }
    return {
      value: bestOption,
      confidence: bestScore > 0 ? 0.78 : 0.58,
      rationale: bestScore > 0 ? `Matched option "${bestOption}" against context.` : `Defaulted to first option "${bestOption}".`,
    };
  }

  if (query.kind === 'score') {
    const positive = matchesAny(combined, [
      /\b(urgent|critical|emergency|severe|high|yes|confirmed|broken|danger|immediately)\b/i,
    ]);
    const negative = matchesAny(combined, [/\b(none|minor|resolved|calm|low|no\s+issue|working)\b/i]);
    const val = clamp(0.5 + positive * 0.2 - negative * 0.2, 0.05, 0.95);
    return {
      value: Number(val.toFixed(2)),
      confidence: 0.74,
      rationale: 'Heuristic polarity score from context.',
    };
  }

  // Generic noul
  const questionTokens = query.question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !['does', 'this', 'that', 'with', 'from', 'have', 'guest', 'case', 'issue', 'need', 'true', 'false'].includes(t));
  const ctxLower = query.context.toLowerCase();
  const hits = questionTokens.filter((t) => ctxLower.includes(t)).length;
  const value = hits > 0 && !/\b(not|no\s+longer|never|false)\b/i.test(ctxLower);
  return {
    value,
    confidence: hits > 0 ? 0.76 : 0.65,
    rationale: value ? 'Context contains matching affirmative indicators.' : 'No affirmative match in context.',
  };
}

export function evaluateDeterministicQuery(
  query: SystemOneQuery,
  note?: string
): SystemOneDecision<unknown> {
  const start = performance.now();
  const ctx = parseTriageContext(query.context);
  const core = inferDomainCore(ctx);

  let value: unknown;
  let confidence = 0.8;
  let rationale = 'Deterministic System-1 evaluation.';

  if (query.id === 'core.category' && query.kind === 'choice') {
    value = query.options.includes(core.category) ? core.category : query.options[0] ?? 'other';
    confidence = core.categoryConfidence;
    rationale = `Classified category as ${String(value)}.`;
  } else if (query.id === 'core.scope' && query.kind === 'choice') {
    value = query.options.includes(core.scope) ? core.scope : query.options[0] ?? 'unit';
    confidence = core.scopeConfidence;
    rationale = `Classified scope as ${String(value)}.`;
  } else if (query.id === 'core.guestImpact' && query.kind === 'choice') {
    value = query.options.includes(core.guestImpact) ? core.guestImpact : query.options[0] ?? 'inconvenience';
    confidence = core.impactConfidence;
    rationale = `Classified guest impact as ${String(value)}.`;
  } else if (query.id === 'core.sentiment' && query.kind === 'choice') {
    value = query.options.includes(core.sentiment) ? core.sentiment : query.options[0] ?? 'calm';
    confidence = core.sentimentConfidence;
    rationale = `Classified guest sentiment as ${String(value)}.`;
  } else if (query.id === 'core.resolvability' && query.kind === 'choice') {
    value = query.options.includes(core.resolvability) ? core.resolvability : query.options[0] ?? 'on-site';
    confidence = core.resolvabilityConfidence;
    rationale = `Classified resolvability as ${String(value)}.`;
  } else if (query.id === 'core.baseUrgency' && query.kind === 'choice') {
    value = query.options.includes(core.baseUrgency) ? core.baseUrgency : query.options[0] ?? 'P2';
    confidence = core.urgencyConfidence;
    rationale = `Classified base urgency as ${String(value)}.`;
  } else if (query.id.startsWith('modifier.') && query.kind === 'noul') {
    const modKey = query.id.slice('modifier.'.length);
    const res = evaluateDeterministicModifier(modKey, ctx, core);
    value = res.value;
    confidence = res.confidence;
    rationale = res.rationale;
  } else if (query.id.startsWith('team.') && query.kind === 'noul') {
    const teamKey = query.id.slice('team.'.length);
    const res = evaluateDeterministicTeam(teamKey, ctx, core);
    value = res.value;
    confidence = res.confidence;
    rationale = res.rationale;
  } else {
    const res = evaluateGenericDeterministicQuery(query);
    value = res.value;
    confidence = res.confidence;
    rationale = res.rationale;
  }

  const latencyMs = Number(Math.max(0.01, performance.now() - start).toFixed(2));
  const provenance: TriageProvenance = {
    engine: 'deterministic-systemone',
    live: false,
    latencyMs,
    ...(note ? { note: note.slice(0, 480) } : {}),
  };

  return {
    id: query.id,
    value,
    confidence: Number(clamp(confidence, 0, 1).toFixed(3)),
    rationale: rationale.slice(0, 300),
    latencyMs,
    provenance,
  };
}

// ---- Wire / LLM Response Validation & Normalization ----

const rawRemoteDecisionSchema = z.object({
  id: z.string().min(1).optional(),
  value: z.unknown(),
  confidence: z.number().optional(),
  rationale: z.string().optional(),
});

function coerceDecisionValue(query: SystemOneQuery, rawValue: unknown): { ok: true; value: unknown } | { ok: false } {
  if (query.kind === 'choice') {
    if (typeof rawValue !== 'string') return { ok: false };
    const trimmed = rawValue.trim();
    const exact = query.options.find((opt) => opt === trimmed);
    if (exact !== undefined) return { ok: true, value: exact };
    const ci = query.options.find((opt) => opt.toLowerCase() === trimmed.toLowerCase());
    if (ci !== undefined) return { ok: true, value: ci };
    return { ok: false };
  }

  if (query.kind === 'score') {
    const num = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' ? Number(rawValue) : Number.NaN;
    if (!Number.isFinite(num)) return { ok: false };
    return { ok: true, value: Number(clamp(num, 0, 1).toFixed(4)) };
  }

  // noul
  if (typeof rawValue === 'boolean') return { ok: true, value: rawValue };
  if (typeof rawValue === 'string') {
    const lower = rawValue.trim().toLowerCase();
    if (lower === 'true' || lower === 'yes' || lower === '1') return { ok: true, value: true };
    if (lower === 'false' || lower === 'no' || lower === '0') return { ok: true, value: false };
  }
  return { ok: false };
}

function buildDeterministicBatch(
  queries: readonly SystemOneQuery[],
  note?: string
): Promise<SystemOneBatchResult> {
  const batchStart = performance.now();
  return Promise.all(
    queries.map(async (q) => evaluateDeterministicQuery(q, note))
  ).then((list) => {
    const latencyMs = Number(Math.max(0.01, performance.now() - batchStart).toFixed(2));
    const decisions: Record<string, SystemOneDecision<unknown>> = {};
    for (const item of list) {
      decisions[item.id] = item;
    }
    return {
      decisions,
      latencyMs,
      provenance: {
        engine: 'deterministic-systemone',
        live: false,
        latencyMs,
        ...(note ? { note: note.slice(0, 480) } : {}),
      },
    };
  });
}

// ---- Backend 1: Wire-Compatible HTTP System-1 (OpenJev / Laya / Kev / Jev API) ----

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await response.body?.cancel?.().catch(() => undefined);
      throw new Error(`systemone-http response exceeded ${maxBytes} byte limit`);
    }
  }

  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`systemone-http response exceeded ${maxBytes} byte limit`);
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released after cancel.
      }
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8').decode(merged);
  }

  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`systemone-http response exceeded ${maxBytes} byte limit`);
  }
  return text;
}

async function evaluateHttpBatch(
  queries: readonly SystemOneQuery[],
  config: SystemOneConfig
): Promise<SystemOneBatchResult> {
  const url = config.systemOneUrl?.trim();
  if (!url) {
    return buildDeterministicBatch(queries, 'systemone-http URL not configured; used deterministic fallback.');
  }

  const endpoint = `${url.replace(/\/+$/, '')}/v1/systemone`;
  const timeoutMs = config.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const fetchFn = config.fetchImpl ?? globalThis.fetch;
  const secrets = [config.systemOneApiKey, config.googleApiKey];
  const start = performance.now();

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (nonEmpty(config.systemOneApiKey)) {
    headers['authorization'] = `Bearer ${config.systemOneApiKey.trim()}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      redirect: 'error',
      credentials: 'omit',
      body: JSON.stringify({
        model: config.systemOneModel ?? 'convaiinnovations/laya-multilingual',
        queries: queries.map((q) => ({
          id: q.id,
          kind: q.kind,
          question: q.question,
          context: q.context,
          ...(q.kind === 'choice' ? { options: [...q.options] } : {}),
        })),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => undefined);
      const note = `systemone-http returned HTTP ${response.status}; fell back to deterministic.`;
      return buildDeterministicBatch(queries, note);
    }

    const rawText = await readBoundedResponseText(response, MAX_SYSTEMONE_HTTP_RESPONSE_BYTES);
    const rawBody = JSON.parse(rawText) as unknown;
    const elapsedMs = Number(Math.max(0.1, performance.now() - start).toFixed(2));

    const obj = typeof rawBody === 'object' && rawBody !== null ? (rawBody as Record<string, unknown>) : {};
    const rawList = Array.isArray(obj['decisions'])
      ? obj['decisions']
      : Array.isArray(obj['results'])
        ? obj['results']
        : queries.length === 1 && 'value' in obj
          ? [{ id: queries[0]!.id, ...obj }]
          : null;

    if (!rawList) {
      return buildDeterministicBatch(queries, 'systemone-http returned unrecognized payload shape; fell back to deterministic.');
    }

    const engineName =
      typeof obj['engine'] === 'string' && obj['engine'].trim()
        ? obj['engine'].trim().slice(0, 80)
        : 'systemone-http';
    const modelName =
      typeof obj['model'] === 'string' && obj['model'].trim()
        ? obj['model'].trim().slice(0, 120)
        : config.systemOneModel ?? 'openjev-laya';
    const remoteLive = typeof obj['live'] === 'boolean' ? obj['live'] : true;

    const byId = new Map<string, z.infer<typeof rawRemoteDecisionSchema>>();
    for (let i = 0; i < rawList.length; i += 1) {
      const parsed = rawRemoteDecisionSchema.safeParse(rawList[i]);
      if (!parsed.success) continue;
      const inferredId = parsed.data.id ?? queries[i]?.id;
      if (inferredId) {
        byId.set(inferredId, parsed.data);
      }
    }

    const decisions: Record<string, SystemOneDecision<unknown>> = {};
    let liveCount = 0;

    await Promise.all(
      queries.map(async (q) => {
        const remote = byId.get(q.id);
        if (remote) {
          const coerced = coerceDecisionValue(q, remote.value);
          if (coerced.ok) {
            liveCount += 1;
            decisions[q.id] = {
              id: q.id,
              value: coerced.value,
              confidence: Number(clamp(remote.confidence ?? 0.82, 0, 1).toFixed(3)),
              ...(remote.rationale ? { rationale: remote.rationale.slice(0, 300) } : {}),
              latencyMs: elapsedMs,
              provenance: {
                engine: engineName,
                model: modelName,
                live: remoteLive,
                latencyMs: elapsedMs,
              },
            };
            return;
          }
        }
        decisions[q.id] = evaluateDeterministicQuery(
          q,
          'Query missing or invalid in systemone-http response; filled via deterministic fallback.'
        );
      })
    );

    if (liveCount === 0) {
      return buildDeterministicBatch(queries, 'systemone-http returned zero valid decisions; fell back to deterministic.');
    }

    return {
      decisions,
      latencyMs: elapsedMs,
      provenance: {
        engine: engineName,
        model: modelName,
        live: remoteLive,
        latencyMs: elapsedMs,
        ...(liveCount < queries.length
          ? { note: `${liveCount}/${queries.length} decisions served from ${engineName}; remainder deterministic fallback.` }
          : {}),
      },
    };
  } catch (err) {
    const safeMsg = sanitizeProviderNote(err, secrets, 'systemone-http request failed');
    return buildDeterministicBatch(queries, `systemone-http unavailable (${safeMsg}); fell back to deterministic.`);
  } finally {
    clearTimeout(timer);
  }
}

// ---- Backend 2: Gemini Fast Batched Structured JSON ----

async function defaultGeminiGenerate(params: {
  apiKey: string;
  model: string;
  contents: unknown;
  config: Record<string, unknown>;
}): Promise<GeminiGenerateContentResponseLike> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    vertexai: false,
    httpOptions: { apiVersion: 'v1beta' },
  });
  const response = await ai.models.generateContent({
    model: params.model,
    contents: params.contents as string,
    config: params.config as GenerateContentConfig,
  });
  return response as unknown as GeminiGenerateContentResponseLike;
}

const geminiBatchResponseSchema = {
  type: 'object',
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          value: {},
          confidence: { type: 'number' },
          rationale: { type: 'string' },
        },
        required: ['id', 'value', 'confidence'],
      },
    },
  },
  required: ['decisions'],
} as const;

async function callGeminiWithTimeout(
  fn: GeminiGenerateContentFn,
  params: Parameters<GeminiGenerateContentFn>[0],
  timeoutMs: number
): Promise<GeminiGenerateContentResponseLike> {
  let handle: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    handle = setTimeout(() => reject(new Error(`Gemini System-1 timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([fn(params), timeoutPromise]);
  } finally {
    if (handle !== null) clearTimeout(handle);
  }
}

async function evaluateGeminiFastBatch(
  queries: readonly SystemOneQuery[],
  config: SystemOneConfig
): Promise<SystemOneBatchResult> {
  const apiKey = config.googleApiKey?.trim() ?? '';
  const generateImpl = config.generateContentImpl ?? defaultGeminiGenerate;
  if (!apiKey && !config.generateContentImpl) {
    return buildDeterministicBatch(queries, 'gemini-fast API key missing; used deterministic fallback.');
  }

  const primaryModel = config.decisionModel?.trim() || DEFAULT_DECISION_MODEL;
  const candidateModels = [
    primaryModel,
    ...(nonEmpty(config.fallbackDecisionModel) && config.fallbackDecisionModel.trim() !== primaryModel
      ? [config.fallbackDecisionModel.trim()]
      : []),
  ];
  const timeoutMs = config.geminiTimeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const secrets = [config.googleApiKey, config.systemOneApiKey];

  // Deduplicate identical context strings to keep the batched prompt ultra-compact and fast
  const uniqueContexts = new Map<string, string>();
  const compactQueries = queries.map((q) => {
    let ctxRef = uniqueContexts.get(q.context);
    if (!ctxRef) {
      ctxRef = `ctx_${uniqueContexts.size + 1}`;
      uniqueContexts.set(q.context, ctxRef);
    }
    return {
      id: q.id,
      kind: q.kind,
      question: q.question,
      contextRef: ctxRef,
      ...(q.kind === 'choice' ? { options: [...q.options] } : {}),
    };
  });

  const contextsPayload = Object.fromEntries(
    [...uniqueContexts.entries()].map(([text, ref]) => [ref, text.slice(0, 6_000)])
  );

  const systemInstruction = [
    'You are an ultra-fast System-1 Hospitality Triage Decision Classifier (Open Jev compatible).',
    'Evaluate EVERY query in the batch using the referenced context.',
    'Return ONLY valid JSON matching { "decisions": [{ "id": string, "value": ..., "confidence": number (0..1), "rationale": string (max 120 chars) }] }.',
    'Strict type rules:',
    '- kind="choice": value MUST be an exact string from that query\'s "options" array.',
    '- kind="score": value MUST be a number between 0 and 1.',
    '- kind="noul": value MUST be a JSON boolean (true or false).',
    '- For modifier.vulnerable-guest: true ONLY if guest explicitly states infant/baby/toddler/elderly/pregnant/medical need (never infer).',
    '- For modifier.building-full-no-relocation: trust buildingFullNoRelocation=true/false in [META] strictly.',
    '- Be calibrated with confidence: use < 0.72 when ambiguous or conflicting.',
  ].join('\n');

  const promptPayload = JSON.stringify({ contexts: contextsPayload, queries: compactQueries });

  let lastErrorNote = 'gemini-fast evaluation failed';

  for (const model of candidateModels) {
    const start = performance.now();
    try {
      const response = await callGeminiWithTimeout(
        generateImpl,
        {
          apiKey,
          model,
          contents: promptPayload,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseJsonSchema: geminiBatchResponseSchema,
            temperature: 0.0,
            maxOutputTokens: 2_048,
          },
        },
        timeoutMs
      );

      const elapsedMs = Number(Math.max(0.1, performance.now() - start).toFixed(2));
      const rawText = extractNonThoughtGeminiText(response);
      if (!rawText) {
        lastErrorNote = `gemini-fast (${model}) returned empty text`;
        continue;
      }

      const parsedJson = JSON.parse(stripCodeFences(rawText)) as unknown;
      const obj = typeof parsedJson === 'object' && parsedJson !== null ? (parsedJson as Record<string, unknown>) : {};
      const rawList = Array.isArray(obj['decisions']) ? obj['decisions'] : null;
      if (!rawList) {
        lastErrorNote = `gemini-fast (${model}) returned non-batch JSON`;
        continue;
      }

      const byId = new Map<string, z.infer<typeof rawRemoteDecisionSchema>>();
      for (const item of rawList) {
        const parsed = rawRemoteDecisionSchema.safeParse(item);
        if (parsed.success && parsed.data.id) {
          byId.set(parsed.data.id, parsed.data);
        }
      }

      const decisions: Record<string, SystemOneDecision<unknown>> = {};
      let liveCount = 0;

      await Promise.all(
        queries.map(async (q) => {
          const remote = byId.get(q.id);
          if (remote) {
            const coerced = coerceDecisionValue(q, remote.value);
            if (coerced.ok) {
              liveCount += 1;
              decisions[q.id] = {
                id: q.id,
                value: coerced.value,
                confidence: Number(clamp(remote.confidence ?? 0.82, 0, 1).toFixed(3)),
                ...(remote.rationale ? { rationale: remote.rationale.slice(0, 300) } : {}),
                latencyMs: elapsedMs,
                provenance: {
                  engine: 'gemini-fast',
                  model,
                  live: true,
                  latencyMs: elapsedMs,
                },
              };
              return;
            }
          }
          decisions[q.id] = evaluateDeterministicQuery(
            q,
            `Query missing/invalid from gemini-fast (${model}); filled via deterministic fallback.`
          );
        })
      );

      if (liveCount === 0) {
        lastErrorNote = `gemini-fast (${model}) yielded zero valid decisions`;
        continue;
      }

      return {
        decisions,
        latencyMs: elapsedMs,
        provenance: {
          engine: 'gemini-fast',
          model,
          live: true,
          latencyMs: elapsedMs,
          ...(liveCount < queries.length
            ? { note: `${liveCount}/${queries.length} decisions from ${model}; remainder deterministic fallback.` }
            : {}),
        },
      };
    } catch (err) {
      lastErrorNote = sanitizeProviderNote(err, secrets, `gemini-fast (${model}) failed`);
    }
  }

  return buildDeterministicBatch(queries, `${lastErrorNote}; fell back to deterministic.`);
}

// ---- Public System-1 Client Factory ----

export function createSystemOneClient(config: SystemOneConfig = {}): SystemOneClient {
  const resolvedBackend = resolveSystemOneBackend(config);

  const evaluateBatch = async (queries: readonly SystemOneQuery[]): Promise<SystemOneBatchResult> => {
    if (queries.length === 0) {
      return {
        decisions: {},
        latencyMs: 0,
        provenance: {
          engine: resolvedBackend === 'deterministic' ? 'deterministic-systemone' : resolvedBackend,
          live: false,
          latencyMs: 0,
          note: 'Empty query batch.',
        },
      };
    }

    if (resolvedBackend === 'systemone-http') {
      return evaluateHttpBatch(queries, config);
    }
    if (resolvedBackend === 'gemini-fast') {
      return evaluateGeminiFastBatch(queries, config);
    }
    return buildDeterministicBatch(queries);
  };

  return {
    resolvedBackend,
    evaluateBatch,
    async choice<T extends string>(input: SystemOneChoiceInput<T>): Promise<SystemOneDecision<T>> {
      const batch = await evaluateBatch([{ kind: 'choice', ...input }]);
      const decision = batch.decisions[input.id];
      if (!decision) {
        return evaluateDeterministicQuery({ kind: 'choice', ...input }) as SystemOneDecision<T>;
      }
      return decision as SystemOneDecision<T>;
    },
    async score(input: SystemOneScoreInput): Promise<SystemOneDecision<number>> {
      const batch = await evaluateBatch([{ kind: 'score', ...input }]);
      const decision = batch.decisions[input.id];
      if (!decision) {
        return evaluateDeterministicQuery({ kind: 'score', ...input }) as SystemOneDecision<number>;
      }
      return decision as SystemOneDecision<number>;
    },
    async noul(input: SystemOneNoulInput): Promise<SystemOneDecision<boolean>> {
      const batch = await evaluateBatch([{ kind: 'noul', ...input }]);
      const decision = batch.decisions[input.id];
      if (!decision) {
        return evaluateDeterministicQuery({ kind: 'noul', ...input }) as SystemOneDecision<boolean>;
      }
      return decision as SystemOneDecision<boolean>;
    },
  };
}
