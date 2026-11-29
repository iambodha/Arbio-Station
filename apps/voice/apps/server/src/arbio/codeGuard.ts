/**
 * Door, key-box, backup and lock codes never reach an LLM, a transcript sent to the API, a trace or
 * a log (docs/product/ARCHITECTURE.md §4, §8). The voice server never asks the API for a code to
 * use; it only learns the guest's own active codes (`GET /guest/access`) so it can recognise and
 * withhold them anywhere they appear. On top of that, any digit run next to a code word is
 * withheld, in English, German, French and Italian.
 *
 * Two strengths:
 * - `forModel`: codes withheld. The Wi-Fi password may pass (the tools only add it when the guest
 *   asked for the Wi-Fi).
 * - `forStorage`: codes AND the session's Wi-Fi password withheld (transcripts pushed to the API,
 *   traces, logs).
 */
export const CODE_WITHHELD = '[code withheld]';
export const WIFI_WITHHELD = '[Wi-Fi password withheld]';

/** Code words, then up to 24 non-digit characters, then a 3–10 digit run (spaces/dashes allowed inside). */
const KEYWORD_CODE = new RegExp(
  String.raw`(\b(?:codes?|pin|pins|passcode|door\s*code|entry\s*code|access\s*code|keypad|key\s*-?\s*box|lock\s*-?\s*box|key\s*safe|keysafe|backup\s*code|` +
    String.raw`zugangscode|türcode|tuercode|schlüsselbox|schluesselbox|schlüsselsafe|schlüsseltresor|schlüsselkasten|tresor|` +
    String.raw`digicode|boîte\s+à\s+clés?|boite\s+a\s+cles?|cadenas|` +
    String.raw`codice|cassetta\s+(?:delle|per\s+le)\s+chiavi|portachiavi)\b)([^0-9\n]{0,24})(\d(?:[\d\s-]{1,12}\d)?)`,
  'giu'
);

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Keyword-based redaction only (no session knowledge). Safe for any log line. */
export function redactCodes(text: string): string {
  return text.replace(KEYWORD_CODE, (match, keyword: string, gap: string, digits: string) =>
    digits.replace(/\D/g, '').length >= 3 ? `${keyword}${gap}${CODE_WITHHELD}` : match
  );
}

interface SessionSecrets {
  codes: Set<string>;
  wifi: Set<string>;
}

export class CodeGuard {
  private readonly sessions = new Map<string, SessionSecrets>();
  private readonly maxSessions: number;

  constructor(options: { maxSessions?: number } = {}) {
    this.maxSessions = options.maxSessions ?? 2_000;
  }

  private secrets(sessionId: string): SessionSecrets {
    let entry = this.sessions.get(sessionId);
    if (!entry) {
      if (this.sessions.size >= this.maxSessions) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      entry = { codes: new Set(), wifi: new Set() };
      this.sessions.set(sessionId, entry);
    }
    return entry;
  }

  /** The guest's own access codes (from `/guest/access`): withheld wherever they appear. */
  registerCodes(sessionId: string, codes: Iterable<string>): void {
    const entry = this.secrets(sessionId);
    for (const code of codes) {
      const clean = typeof code === 'string' ? code.trim() : '';
      if (clean.length >= 3 && clean.length <= 32) entry.codes.add(clean);
    }
  }

  /** The unit's Wi-Fi password: allowed to the model on request, never stored or logged. */
  registerWifiPassword(sessionId: string, password: string | null | undefined): void {
    const clean = typeof password === 'string' ? password.trim() : '';
    if (clean.length >= 4 && clean.length <= 128) this.secrets(sessionId).wifi.add(clean);
  }

  forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** Text bound for a model (Gemini Live, supervisor): codes withheld. */
  forModel(sessionId: string, text: string): string {
    return redactCodes(this.replaceKnown(text, this.sessions.get(sessionId)?.codes, CODE_WITHHELD));
  }

  /** Text bound for the API, a trace or a log: codes and the Wi-Fi password withheld. */
  forStorage(sessionId: string, text: string): string {
    const entry = this.sessions.get(sessionId);
    return this.replaceKnown(this.forModel(sessionId, text), entry?.wifi, WIFI_WITHHELD);
  }

  private replaceKnown(text: string, secrets: Set<string> | undefined, marker: string): string {
    if (!secrets || secrets.size === 0 || !text) return text;
    let out = text;
    for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
      // Codes spoken with spaces ("4 7 1 1") are caught too: digits may be separated.
      const pattern = /^\d+$/.test(secret)
        ? new RegExp(`(?<!\\d)${secret.split('').map(escapeRegExp).join('[\\s-]?')}(?!\\d)`, 'g')
        : new RegExp(escapeRegExp(secret), 'g');
      out = out.replace(pattern, marker);
    }
    return out;
  }
}

/** Deep variant for JSON-like values: every string is guarded and any `code`/`codes` key is dropped. */
export function guardDeepDroppingCodes<T>(value: T, guard: (text: string) => string, depth = 0): T {
  if (typeof value === 'string') return guard(value) as T;
  if (depth > 12 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => guardDeepDroppingCodes(item, guard, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'code' || key === 'codes') continue;
    out[key] = guardDeepDroppingCodes(item, guard, depth + 1);
  }
  return out as T;
}
