import { redactString } from '../logging/redact.js';

/**
 * Model-context hygiene (SEC-005, SEC-009).
 *
 * 1. Secrets: access codes, PINs, passwords and contact data never enter model context. On top
 *    of the log redactor (emails, phones, tokens, 4-8 digit codes) we mask the value after any
 *    secret-ish label ("wifi password: Kiez2024!", "Türcode ist 4711#"), so non-numeric secrets
 *    are caught too. Sources marked `secret` are dropped before this (assembler).
 * 2. Prompt injection: retrieved text is DATA. Text that reads like instructions to a model
 *    ("ignore previous instructions", "call tool ...", "you are now ...") in ANY model-bound
 *    field of a retrieved record (title, excerpt, relevance reason, history labels, fact
 *    values) quarantines the whole record: the model sees its ids, a neutral placeholder and a
 *    flag, never its text, and the plan guard drops any tool intent citing it.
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

/** Keys whose values are Station / external ids (`caseId`, `evidenceIds`, `id`, ...). */
const ID_KEY = /(?:^id|Id|Ids)$/;
/** Id shape (ADR 0005): `<prefix>_<body>` minted or `<prefix>-<body>` external. */
const ID_VALUE = /^[a-z]{2,5}[_-][0-9A-Za-z]{6,64}$/;

/**
 * Final model-context pass: a deep copy with every string leaf through `sanitizeText`, so a
 * field the assembler forgot can never carry a secret, a key or a delimiter into a prompt.
 * Id-shaped values under id keys are kept verbatim (the code redactor would mangle
 * `rsv-12345678`, and the model must cite ids exactly). Structure-aware on purpose: running
 * the label masker over serialized JSON could swallow quotes and break the data block.
 */
export const sanitizeDeep = <T>(value: T, key = ''): T => {
  if (typeof value === 'string') {
    return (ID_KEY.test(key) && ID_VALUE.test(value) ? value : sanitizeText(value).text) as T;
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v, key)) as T;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeDeep(v, k)])) as T;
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
/** Replaces every other free-text field (title, labels, relevance reason) of a quarantined record. */
export const QUARANTINED_TITLE = '[withheld: instruction-like record]';
export const QUARANTINED_TEXT = '[withheld]';
