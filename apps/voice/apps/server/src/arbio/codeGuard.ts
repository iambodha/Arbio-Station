/**
 * Backup/access codes must never enter LLM context, transcripts, recordings, traces or logs
 * (INTEGRATION.md §4 "Backup codes", SECURITY.md). The voice side never fetches a code; this
 * guard is the last line of defence for codes that sit in the data pack (smart_locks.json
 * accessCodes, and past conversations that quote them).
 */
const REDACTED = '[code withheld]';

/** Fixture keybox codes registered by default so spoken/logged paths always withhold them. */
export const DEFAULT_FIXTURE_CODES = ['2580', '1938'] as const;

let knownCodes: readonly string[] = [...DEFAULT_FIXTURE_CODES];

/** Register the code values of the loaded data pack (called once at startup and in tests). */
export function registerKnownCodes(codes: Iterable<string>): void {
  knownCodes = [...new Set([...knownCodes, ...[...codes].filter((c) => typeof c === 'string' && c.length >= 4)])]
    .sort((a, b) => b.length - a.length);
}

export function registerCodesFromSmartLocks(smartLocks: { accessCodes?: readonly { code?: unknown }[] } | undefined): void {
  registerKnownCodes((smartLocks?.accessCodes ?? []).map((c) => (typeof c.code === 'string' ? c.code : '')));
}

/** A 4–8 digit run right after a code/PIN keyword ("code 1234", "PIN: 9876", "Code ist 4711"). */
const KEYWORD_CODE = /\b(code|pin|passcode|zugangscode|türcode|keybox|key box|schlüsselbox)\b([^0-9\n]{0,24})(\d[\d\s-]{2,10}\d)/gi;

export function redactCodes(text: string): string {
  let out = text;
  for (const code of knownCodes) {
    if (/^\d{4,8}$/.test(code)) {
      const words = ['zero|oh', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
      const separated = new RegExp(`\\b${[...code].join('[\\s-]*')}\\b`, 'g');
      const spoken = new RegExp(`\\b${[...code].map(digit => `(?:${words[Number(digit)]})`).join('[\\s,-]+')}\\b`, 'gi');
      out = out.replace(separated, REDACTED).replace(spoken, REDACTED);
    } else if (out.includes(code)) {
      out = out.split(code).join(REDACTED);
    }
  }
  const spokenDigits = /\b(code|pin|passcode|access code|door code)\b([^\n.]{0,24}?)((?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)[\s,-]+){3,}(?:zero|oh|one|two|three|four|five|six|seven|eight|nine))\b/gi;
  out = out.replace(spokenDigits, (_m, kw: string, gap: string) => `${kw}${gap}${REDACTED}`);
  return out.replace(KEYWORD_CODE, (_m, kw: string, gap: string) => `${kw}${gap}${REDACTED}`);
}

/** Deep-redacts every string in a JSON-like value; drops any `code` property outright. */
export function redactCodesDeep<T>(value: T): T {
  if (typeof value === 'string') return redactCodes(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactCodesDeep(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'code' || k === 'codes') continue;
      out[k] = redactCodesDeep(v);
    }
    return out as T;
  }
  return value;
}

export function containsKnownCode(text: string): boolean {
  return knownCodes.some((c) => text.includes(c));
}
