/**
 * Redaction for logs. Two layers:
 * 1. Keys: any value under a sensitive key (password, secret, token, code, pin, wifi, email,
 *    phone, cookie, authorization, signature, otp, guest/first/last/full name, …) is replaced.
 * 2. Strings: emails, phone numbers, JWT-like tokens and 4–8 digit codes inside any string are
 *    masked, so a code or address that slips into a message or error text never reaches logs.
 * Free-text personal names cannot be detected reliably; never log free text from guests.
 */

export const REDACTED = '[REDACTED]';

const SENSITIVE_WORDS = new Set([
  'password',
  'passwd',
  'pwd',
  'pass',
  'passphrase',
  'secret',
  'secrets',
  'token',
  'tokens',
  'code',
  'codes',
  'pin',
  'pins',
  'wifi',
  'otp',
  'totp',
  'authorization',
  'cookie',
  'cookies',
  'signature',
  'apikey',
  'email',
  'emails',
  'mail',
  'phone',
  'phones',
  'mobile',
  'iban',
]);

const NAME_QUALIFIERS = new Set(['guest', 'first', 'last', 'full', 'given', 'family', 'sur']);

/** Keys that look sensitive by their words but carry no secret (error and HTTP status codes). */
const SAFE_KEYS = new Set(['errorCode', 'statusCode', 'status']);

const wordsOf = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.toLowerCase());

export const isSensitiveKey = (key: string): boolean => {
  if (SAFE_KEYS.has(key)) return false;
  const words = wordsOf(key);
  if (words.some((w) => SENSITIVE_WORDS.has(w))) return true;
  if (words.join('') === 'apikey' || words.join('') === 'privatekey') return true;
  return words.includes('name') && words.some((w) => NAME_QUALIFIERS.has(w));
};

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
/**
 * International (+49 …, 0049 …) phone numbers with spaces, dashes, dots, slashes, brackets.
 * Not inside identifiers such as "cas-00000000000a".
 */
const PHONE_INTL = /(?<![\w-])(?:\+|00)\d[\d\s\-./()]{6,}\d(?!\w)/g;
/** National numbers like 030 23125724 or 0151-2345678. */
const PHONE_NATIONAL = /(?<![\w-])0\d{2,5}[\s\-/]\d{3,}(?:[\s-]\d{2,})*(?!\w)/g;
/**
 * 4–8 digit codes (door, key box, PIN, TOTP) standing alone or after a dash ("Gartenhof-5520").
 * Not when part of a word or longer number, a decimal or time, or the year of an ISO date.
 */
const CODE = /(?<![\w.:])\d{4,8}(?!\w|-\d{2}-\d{2}|[.:]\d)/g;

export const redactString = (value: string): string =>
  value
    .replace(EMAIL, '[EMAIL]')
    .replace(JWT, '[TOKEN]')
    .replace(BEARER, '$1 [TOKEN]')
    .replace(PHONE_INTL, '[PHONE]')
    .replace(PHONE_NATIONAL, '[PHONE]')
    .replace(CODE, '[CODE]');

const MAX_DEPTH = 8;

/** Returns a deep copy with sensitive keys and string patterns redacted. Never throws. */
export const redact = (
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown => {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (depth >= MAX_DEPTH) return '[Truncated]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isSensitiveKey(k) ? REDACTED : redact(v, depth + 1, seen);
  }
  return out;
};
