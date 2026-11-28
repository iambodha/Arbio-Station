import { placeholderPattern, secretPlaceholder } from '../../db/access-secrets.js';
import type { AccessSecretKind, SecretOccurrence } from '../../db/evidence-schema.js';
import { zonedToUtc } from './time.js';

/**
 * Secret scrubbing (SEC-005). Pure: no I/O, no clock.
 *
 * Two detectors feed one dictionary of known values:
 * 1. Structured fields (smart_locks.accessCodes[].code, checkInSteps[].lock.defaultCode,
 *    profile.wifiDetails.password) are registered by the importer with their exact identity.
 * 2. `detectSecretsInText` finds values in free text by context: a code keyword ("code",
 *    "Türcode", "PIN", ...) followed by a 4-8 digit token, "Wifi: <ssid> / <password>",
 *    "Passwort: <value>". Dates, years after a month name, decimals and times are not codes,
 *    so postal codes (12047), years (2026) and amounts stay intact.
 * Then `replaceSecrets` replaces every known value in every string (exact match on token
 * boundaries) with `⟦secret:<kind>:<sec_id>⟧`, so a code is caught even where it appears without
 * context (a guest repeating their PIN). A trailing `#` (press hash) stays outside the
 * placeholder, so rehydration is exact.
 */

export interface DetectedSecret {
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly kind: AccessSecretKind;
  readonly validFrom: Date | null;
  readonly validUntil: Date | null;
}

const MONTHS: Record<string, number> = {
  january: 1,
  januar: 1,
  jänner: 1,
  february: 2,
  februar: 2,
  march: 3,
  märz: 3,
  april: 4,
  may: 5,
  mai: 5,
  june: 6,
  juni: 6,
  july: 7,
  juli: 7,
  august: 8,
  september: 9,
  october: 10,
  oktober: 10,
  november: 11,
  december: 12,
  dezember: 12,
};
const MONTH_ALT = Object.keys(MONTHS).join('|');

const CODE_KEYWORD =
  /(?<![\p{L}])(?:t(?:ü|ue)rcode|zugangscode|abholcode|tastencode|passcode|code|pin)(?![\p{L}])/giu;
const NOT_A_CODE_BEFORE = /(?:post|zip|postal|area|error|fehler|discount|coupon|rabatt)[\s-]*$/iu;
/** 4-8 digits on token boundaries, optional trailing '#'; not part of a date/decimal/time. */
const DIGIT_TOKEN = /(?<![\p{L}\p{N}]|\p{N}[.,:/-])(\p{N}{4,8})(?![\p{L}\p{N}]|[.,:/-]\p{N})/gu;
const MONTH_BEFORE = new RegExp(`(?:${MONTH_ALT})\\s+$`, 'iu');
const YEAR_BEFORE = /(?:since|seit|in|im|from|bis|until|year|jahr|bj\.?|baujahr|\()\s*$/iu;
const WIFI_PAIR =
  /(?<![\p{L}])(?:wi-?fi|wlan)\s*:\s*\**([^\s/*]+)\**\s*\/\s*\**([^\s*]+?)\**(?=[\s.,;)]*(?:$|\n)|\s)/giu;
const PASSWORD_FIELD =
  /(?<![\p{L}])(?:passwort|password|kennwort|wlan-passwort|wifi-passwort)\s*[:=]\s*\**([^\s*]+?)\**(?=[\s.,;)]*(?:$|\n)|\s)/giu;

/** How far after a keyword the value may be (same line). */
const KEYWORD_WINDOW = 60;

const kindFromContext = (context: string): AccessSecretKind => {
  if (/key ?box|schl(?:ü|ue)sselbox|safe/iu.test(context)) return 'keybox_code';
  if (/pick-?up|locker|keypoint|trafik|abhol/iu.test(context)) return 'locker_code';
  if (
    /building|haust(?:ü|ue)r|house door|front door|entrance|eingang|gate|tor\b|t(?:ü|ue)rcode/iu.test(
      context,
    )
  )
    return 'door_code';
  return 'access_code';
};

interface Validity {
  readonly validFrom: Date | null;
  readonly validUntil: Date | null;
}

const NO_VALIDITY: Validity = { validFrom: null, validUntil: null };

/** "ab dem 01.12.2026, 00:00 Uhr" / "from 01.12.2026" / "valid from 2026-12-01". */
const validFromText = (text: string, timeZone: string): Date | null => {
  const de =
    /(?:ab|from|valid from|gültig ab)\s+(?:dem\s+)?(\d{2})\.(\d{2})\.(\d{4})(?:,?\s*(\d{2}):(\d{2}))?/iu.exec(
      text,
    );
  if (de) {
    const [, d, m, y, hh, mm] = de;
    return zonedToUtc(`${y}-${m}-${d}`, `${hh ?? '00'}:${mm ?? '00'}`, timeZone);
  }
  const iso = /(?:valid from|gültig ab)\s+(\d{4}-\d{2}-\d{2})/iu.exec(text);
  return iso?.[1] ? zonedToUtc(iso[1], '00:00', timeZone) : null;
};

const monthWindow = (monthName: string, year: string, timeZone: string): Validity => {
  const month = MONTHS[monthName.toLowerCase()];
  if (!month) return NO_VALIDITY;
  const y = Number(year);
  const next = month === 12 ? { y: y + 1, m: 1 } : { y, m: month + 1 };
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    validFrom: zonedToUtc(`${y}-${pad(month)}-01`, '00:00', timeZone),
    validUntil: zonedToUtc(`${next.y}-${pad(next.m)}-01`, '00:00', timeZone),
  };
};

const lineBounds = (text: string, index: number): { start: number; end: number } => {
  const start = text.lastIndexOf('\n', index - 1) + 1;
  const nl = text.indexOf('\n', index);
  return { start, end: nl === -1 ? text.length : nl };
};

const trimValue = (value: string): string => value.replace(/[.,;:)!?]+$/u, '');

export interface DetectOptions {
  /** Interprets local validity dates ("ab dem 01.12.2026"). */
  readonly timeZone?: string;
  /** Extra context for the kind when the line itself says nothing (e.g. the article title). */
  readonly contextHint?: string;
}

/** Finds access secrets in free text by context. Placeholders already in the text are ignored. */
export const detectSecretsInText = (
  text: string,
  options: DetectOptions = {},
): DetectedSecret[] => {
  const timeZone = options.timeZone ?? 'Europe/Berlin';
  const hint = options.contextHint ?? '';
  const found: DetectedSecret[] = [];
  const taken = (start: number, end: number) =>
    found.some((f) => start < f.end && f.start < end) ||
    [...text.matchAll(placeholderPattern())].some(
      (p) => start < (p.index ?? 0) + p[0].length && (p.index ?? 0) < end,
    );
  const textValidFrom = validFromText(text, timeZone);

  for (const m of text.matchAll(WIFI_PAIR)) {
    const raw = m[2];
    if (!raw) continue;
    const value = trimValue(raw);
    const start = (m.index ?? 0) + m[0].indexOf(raw, m[0].indexOf('/'));
    if (value.length < 4 || value.startsWith('⟦') || taken(start, start + value.length)) continue;
    found.push({ start, end: start + value.length, value, kind: 'wifi_password', ...NO_VALIDITY });
  }
  for (const m of text.matchAll(PASSWORD_FIELD)) {
    const raw = m[1];
    if (!raw) continue;
    const value = trimValue(raw);
    const start = (m.index ?? 0) + m[0].lastIndexOf(raw);
    if (value.length < 4 || value.startsWith('⟦') || taken(start, start + value.length)) continue;
    found.push({ start, end: start + value.length, value, kind: 'wifi_password', ...NO_VALIDITY });
  }
  for (const k of text.matchAll(CODE_KEYWORD)) {
    const kwStart = k.index ?? 0;
    const kwEnd = kwStart + k[0].length;
    const line = lineBounds(text, kwStart);
    if (NOT_A_CODE_BEFORE.test(text.slice(line.start, kwStart))) continue;
    const windowEnd = Math.min(line.end, kwEnd + KEYWORD_WINDOW);
    const window = text.slice(kwEnd, windowEnd);
    for (const t of window.matchAll(DIGIT_TOKEN)) {
      const value = t[1] as string;
      const start = kwEnd + (t.index ?? 0);
      const before = text.slice(kwEnd, start);
      // The value follows its keyword closely ("code for all doors: 1234"), in the same sentence.
      if (/[.!?]\s/u.test(before) || before.trim().split(/\s+/u).filter(Boolean).length > 4) break;
      if (MONTH_BEFORE.test(before)) continue;
      if (/^(?:19|20)\d{2}$/u.test(value) && YEAR_BEFORE.test(before)) continue;
      if (taken(start, start + value.length)) break;
      const month = new RegExp(`(${MONTH_ALT})\\s+(\\d{4})\\s*:?\\s*$`, 'iu').exec(before);
      const validity = month?.[1] && month[2] ? monthWindow(month[1], month[2], timeZone) : null;
      const lineKind = kindFromContext(text.slice(line.start, start));
      found.push({
        start,
        end: start + value.length,
        value,
        kind: lineKind === 'access_code' && hint ? kindFromContext(hint) : lineKind,
        validFrom: validity?.validFrom ?? textValidFrom,
        validUntil: validity?.validUntil ?? null,
      });
      break;
    }
  }
  return found.sort((a, b) => a.start - b.start);
};

// ---------------------------------------------------------------------------------------------
// Dictionary replacement
// ---------------------------------------------------------------------------------------------

/** Scope of the record a string belongs to; used to pick the right vault row for a value. */
export interface ScopeHint {
  readonly reservationIds?: readonly string[];
  readonly unitIds?: readonly string[];
  readonly nodeIds?: readonly string[];
}

export interface DictionaryEntry {
  readonly id: string;
  readonly kind: AccessSecretKind;
  readonly value: string;
  readonly origin: 'structured' | 'detected';
  readonly reservationId: string | null;
  readonly unitId: string | null;
  readonly nodeId: string | null;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const scopeScore = (e: DictionaryEntry, hint: ScopeHint): number =>
  (e.reservationId && hint.reservationIds?.includes(e.reservationId) ? 8 : 0) +
  (e.unitId && hint.unitIds?.includes(e.unitId) ? 4 : 0) +
  (e.nodeId && hint.nodeIds?.includes(e.nodeId) ? 2 : 0) +
  (e.origin === 'structured' ? 1 : 0);

export interface Replacement {
  readonly secretId: string;
  readonly count: number;
}

/**
 * Known secret values → vault entries. `replace` swaps every occurrence of every known value in
 * a string for its placeholder (longest values first; placeholders are never touched again).
 */
export class SecretDictionary {
  readonly #byValue = new Map<string, DictionaryEntry[]>();
  #patterns: { value: string; re: RegExp }[] | null = null;

  add(entry: DictionaryEntry): void {
    if (entry.value.trim().length < 4) return;
    const list = this.#byValue.get(entry.value) ?? [];
    if (!list.some((e) => e.id === entry.id)) list.push(entry);
    this.#byValue.set(entry.value, list);
    this.#patterns = null;
  }

  has(value: string): boolean {
    return this.#byValue.has(value);
  }

  entriesFor(value: string): readonly DictionaryEntry[] {
    return this.#byValue.get(value) ?? [];
  }

  values(): readonly string[] {
    return [...this.#byValue.keys()];
  }

  #pick(value: string, hint: ScopeHint): DictionaryEntry {
    const list = this.#byValue.get(value) ?? [];
    return [...list].sort(
      (a, b) => scopeScore(b, hint) - scopeScore(a, hint) || a.id.localeCompare(b.id),
    )[0] as DictionaryEntry;
  }

  replace(text: string, hint: ScopeHint = {}): { text: string; replaced: Replacement[] } {
    if (!this.#patterns) {
      this.#patterns = [...this.#byValue.keys()]
        .sort((a, b) => b.length - a.length || a.localeCompare(b))
        .map((value) => ({
          value,
          re: new RegExp(
            `(?<![\\p{L}\\p{N}]|\\p{N}[.,:/-])${escapeRegExp(value)}(?![\\p{L}\\p{N}]|[.,:/-]\\p{N})`,
            'gu',
          ),
        }));
    }
    const counts = new Map<string, number>();
    // Split on placeholders so their ids are never matched again.
    const parts = text.split(/(⟦secret:[a-z_]+:sec_[0-9a-f]{32}⟧)/u);
    const out = parts.map((part) => {
      if (part.startsWith('⟦secret:')) return part;
      let s = part;
      for (const { value, re } of this.#patterns ?? []) {
        if (!s.includes(value)) continue;
        s = s.replace(re, () => {
          const entry = this.#pick(value, hint);
          counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
          return secretPlaceholder(entry.kind, entry.id);
        });
      }
      return s;
    });
    return {
      text: out.join(''),
      replaced: [...counts.entries()].map(([secretId, count]) => ({ secretId, count })),
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Deep walk over JSON records
// ---------------------------------------------------------------------------------------------

const pointerEscape = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');

/** Calls `visit` for every string in a JSON value with its JSON pointer. */
export const forEachString = (
  value: unknown,
  visit: (text: string, path: string) => void,
  path = '',
): void => {
  if (typeof value === 'string') visit(value, path);
  else if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) forEachString(v, visit, `${path}/${i}`);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value))
      forEachString(v, visit, `${path}/${pointerEscape(k)}`);
  }
};

/** Returns a deep copy with every string mapped (keys untouched). */
export const mapStrings = <T>(
  value: T,
  map: (text: string, path: string) => string,
  path = '',
): T => {
  if (typeof value === 'string') return map(value, path) as T;
  if (Array.isArray(value)) return value.map((v, i) => mapStrings(v, map, `${path}/${i}`)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value))
      out[k] = mapStrings(v, map, `${path}/${pointerEscape(k)}`);
    return out as T;
  }
  return value;
};

/** Records where each secret id was placed (for access_secrets.occurrences; no values). */
export class OccurrenceLog {
  readonly #by = new Map<string, SecretOccurrence[]>();
  add(secretId: string, occurrence: SecretOccurrence): void {
    const list = this.#by.get(secretId) ?? [];
    if (
      !list.some(
        (o) =>
          o.table === occurrence.table &&
          o.recordId === occurrence.recordId &&
          o.path === occurrence.path,
      )
    )
      list.push(occurrence);
    this.#by.set(secretId, list);
  }
  of(secretId: string): SecretOccurrence[] {
    return [...(this.#by.get(secretId) ?? [])].sort(
      (a, b) =>
        a.table.localeCompare(b.table) ||
        a.recordId.localeCompare(b.recordId) ||
        a.path.localeCompare(b.path),
    );
  }
  total(): number {
    let n = 0;
    for (const list of this.#by.values()) n += list.length;
    return n;
  }
}
