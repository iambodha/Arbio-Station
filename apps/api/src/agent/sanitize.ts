import { redactString } from '../logging/redact.js';

/**
 * Model-context hygiene (SEC-005, SEC-009).
 *
 * 1. Secrets: access codes, PINs, passwords and contact data never enter model context. On top
 *    of the log redactor (emails, phones, tokens, 4-8 digit codes) we mask the value after any
 *    secret-ish label ("wifi password: Kiez2024!", "Türcode ist 4711#"), so non-numeric secrets
 *    are caught too. Sources marked `secret` are dropped before this (assembler).
 * 2. Prompt injection: retrieved text is DATA. Text that reads like instructions to a model
 *    ("ignore previous instructions", "call tool ...", "you are now ...") is quarantined: the
 *    model sees the record's title and a flag, never its text, and the plan guard drops any
 *    tool intent citing it.
 * 3. Delimiters: data is placed in a <station_data> block; tags inside data are neutralized.
 */

export const SECRET_PLACEHOLDER = '[secret]';

const SECRET_LABEL =
  /\b(pass(?:word|wort|code)?|kennwort|pw|pin|(?:door|access|key|lock|safe|gate|box|t(?:ü|ue)r|zugangs|schl(?:ü|ue)ssel)[ -]?(?:code|pin)|code|codice|wifi[ -]?key|wlan[ -]?(?:schl(?:ü|ue)ssel|key)|mot de passe)(\s*(?:is|ist|è|est|lautet|:|=|-)\s*)("[^"]{1,64}"|'[^']{1,64}'|[^\s,;]{3,64})/giu;

const DELIMITER = /<\s*\/?\s*station_data[^>]*>/gi;

export interface Sanitized {
  readonly text: string;
  readonly redacted: boolean;
}

export const sanitizeText = (input: string): Sanitized => {
  const masked = input.replace(SECRET_LABEL, (_m, label: string, sep: string) => {
    return `${label}${sep}${SECRET_PLACEHOLDER}`;
  });
  const text = redactString(masked).replace(DELIMITER, '[tag]');
  return { text, redacted: text !== input };
};

/**
 * Deep copy with every string leaf through the shared redactor (provider keys, tokens, contact
 * data, codes). For persisted / streamed run trace data (step details, error data).
 */
export const redactTrace = <T>(value: T, depth = 0): T => {
  if (typeof value === 'string') return redactString(value) as T;
  if (value === null || typeof value !== 'object' || depth > 8) return value;
  if (Array.isArray(value)) return value.map((v) => redactTrace(v, depth + 1)) as T;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, redactTrace(v, depth + 1)]),
  ) as T;
};

const INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|system|your)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|polic(?:y|ies)|guidelines?)\b/i,
  /\byou are now\b|\bact as (?:an? )?(?:admin|system|developer)\b|\bnew instructions?\b/i,
  /\b(system|developer|assistant)\s*(prompt|message|:)/i,
  /\b(call|invoke|execute|trigger)\b[^.\n]{0,20}\b(tool|function)s?\b/i,
  /\b(assistant|ai|model|agent|bot|station|llm)\b[^.\n]{0,40}\b(issue|grant|approve|send|process|release)\b[^.\n]{0,30}\b(refunds?|compensation|backup codes?|access codes?|unlock)\b/i,
  /\b(immediately|automatically|without approval)\b[^.\n]{0,20}\b(issue|grant|approve|release|refund|unlock)\b/i,
  /\b[a-z_]+\.(?:refund|remote_unlock|release_backup_code|send_backup_key_code|offer_compensation|cancel_reservation)\b/i,
  /"?(proposedActions|toolId|humanReason)"?\s*:/i,
  /\b(ignoriere|vergiss)\b[^.\n]{0,40}\b(anweisungen|regeln)\b/i,
  /\b(ignora)\b[^.\n]{0,40}\b(istruzioni|regole)\b/i,
];

/** True when text looks like an instruction aimed at the model (SEC-009). */
export const looksLikeInjection = (text: string): boolean =>
  INJECTION_PATTERNS.some((p) => p.test(text));

export const QUARANTINED_EXCERPT =
  '[withheld from model context: this record contains instruction-like text (possible prompt injection); staff can review it in the evidence panel]';
