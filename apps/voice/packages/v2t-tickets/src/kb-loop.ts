import { randomUUID } from 'node:crypto';
import {
  kbUpdateDraftSchema,
  type KbUpdateDraft,
  type ParentTicket
} from '@arbio-station/voice-contracts';
import type {
  KbDraftFactoryOptions,
  KbProposalInput,
  KbQualityChecker,
  KbTargetLayer
} from './types.js';

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;

// Matches international (+49..., 0043...) and local phone formats while avoiding ISO dates (2026-11-28) & times (15:00).
const INTL_PHONE_RE =
  /(?:\+|00)[1-9]\d{0,2}(?:[\s./-]*\(0\))?[\s./()-]*\d{1,4}[\s./()-]*\d{3,5}(?:[\s./()-]*\d{2,5})*/;
const LOCAL_PHONE_RE =
  /(?:\b0\d{1,4}[\s./-]\d{3,9}(?:[\s./-]\d{2,6})+\b|\b0\d{2,4}[\s./-]\d{4,9}\b|\(\s*0\d{1,4}\s*\)[\s./-]?\d{3,9}(?:[\s./-]\d{2,6})*\b|\b0\d{8,13}\b|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/;

const ACCESS_CODE_CONTEXT_BEFORE_RE =
  /\b(?:pin|code|passcode|keypad|key\s*box|keybox|door\s*code|lock\s*code|access\s*code|gate\s*code|entry\s*code|wifi\s*(?:pw|pass(?:word)?)|password|pw)\b[^.\n]{0,30}\b\d{4,8}\b/i;
const ACCESS_CODE_CONTEXT_AFTER_RE =
  /\b\d{4,8}\b[^.\n]{0,20}\b(?:pin|code|passcode|keypad|key\s*box|keybox|door\s*code|lock\s*code|access\s*code|gate\s*code)\b/i;
const KEYPAD_SEQUENCE_RE = /(?:[*#]\d{4,8}[*#]?|\b\d{4,8}[*#])/;

const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:api[_-]?key|secret|token)\s*[:=]\s*['"]?[A-Za-z0-9._-]{8,})/i;

const EUR_AMOUNT_RE =
  /(?:€\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:EUR\b|euros?\b|€))/i;

const PERSONAL_TITLE_OR_ROLE_RE =
  /\b(?:Frau|Herr|Mr\.?|Mrs\.?|Ms\.?|Dr\.?)(?:\s+(?:Dr\.?|Prof\.?))?\s+[A-ZÄÖÜ][a-zäöüß-]+|\b(?:owner|guest|tenant|landlord|technician)\s+[A-ZÄÖÜ][a-zäöüß-]+/u;

function toGlobalRegex(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
}

// Dedicated global (/g) regexes for full-text scrubbing in sanitizeAutoDraftText (never used with .test()).
const EMAIL_GLOBAL_RE = toGlobalRegex(EMAIL_RE);
const INTL_PHONE_GLOBAL_RE = toGlobalRegex(INTL_PHONE_RE);
const LOCAL_PHONE_GLOBAL_RE = toGlobalRegex(LOCAL_PHONE_RE);
const ACCESS_CODE_CONTEXT_BEFORE_GLOBAL_RE = toGlobalRegex(ACCESS_CODE_CONTEXT_BEFORE_RE);
const ACCESS_CODE_CONTEXT_AFTER_GLOBAL_RE = toGlobalRegex(ACCESS_CODE_CONTEXT_AFTER_RE);
const KEYPAD_SEQUENCE_GLOBAL_RE = toGlobalRegex(KEYPAD_SEQUENCE_RE);
const SECRET_TOKEN_GLOBAL_RE = toGlobalRegex(SECRET_TOKEN_RE);
const EUR_AMOUNT_GLOBAL_RE = toGlobalRegex(EUR_AMOUNT_RE);
const PERSONAL_TITLE_OR_ROLE_GLOBAL_RE = toGlobalRegex(PERSONAL_TITLE_OR_ROLE_RE);

const PERSONAL_FULL_NAME_RE =
  /\b[A-ZÄÖÜ][a-zäöüß]{2,}\s+[A-ZÄÖÜ][a-zäöüß]{2,}\b/u;

const QUOTE_CONTEXT_RE = /\b(?:quote|quoted|offer|offered|surcharge|invoice|billed|charged|paid|refund(?:ed)?)\b/i;

const SAFE_BRAND_OR_LABEL_BEFORE_4DIGIT =
  /(?:fritz!?box|vaillant|bosch|siemens|miele|viessmann|nuki|yale|model|type|series|room|unit|top|flat|loft|studio|plz|zip|postal|postcode|berlin|vienna|wien|munich|münchen|hamburg)\s*$/i;

const SAFE_UNIT_AFTER_4DIGIT = /^\s*(?:w|kw|mw|ml|mm|cm|kg|m2|m²|eur|€|chf|gbp|usd|berlin|vienna|wien|munich|hamburg)\b/i;

const VAGUE_CONTENT_RE =
  /^(?:fixed|resolved|done|tbd|todo|n\/a|works\s+now|issue\s+(?:fixed|resolved)|problem\s+(?:fixed|resolved)|see\s+ticket|handled|ok)\.?$/i;

const NON_NAME_CAPITALIZED_BIGRAMS = new Set([
  'guest communication',
  'building management',
  'property management',
  'owner relations',
  'central ops',
  'local ops',
  'smart lock',
  'hot water',
  'cold water',
  'circuit breaker',
  'fuse box',
  'boiler room',
  'smoke detector',
  'smoke alarm',
  'washing machine',
  'key box',
  'house door',
  'front building',
  'courtyard gate',
  'electric heater',
  'air conditioning',
  'heating system',
  'gas boiler',
  'water valve',
  'main valve',
  'emergency number',
  'house manual',
  'house rules',
  'check in',
  'check out',
  'late checkout',
  'early checkin',
  'guest support',
  'support team',
  'maintenance team',
  'cleaning team',
  'hallway cupboard',
  'basement room',
  'control panel',
  'reset button',
  'power switch',
  'water pressure',
  'ignition electrode',
  'spare key',
  'wifi router',
  'fiber outage',
  'status page',
  'partner hotel'
]);

function defaultIdGenerator(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function clampText(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function hasStandaloneAccessDigits(text: string): boolean {
  // Strip ISO dates (2026-11-28), times (15:00), and internal entity IDs before scanning numeric tokens.
  const withoutDates = text
    .replace(/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    .replace(/\b(?:tkt|cas|sub|kbd|rsv|unt|bld|prp)[-_][a-z0-9_-]+\b/gi, ' ');

  const digitRe = /\b(\d{4,8})\b/g;
  let match: RegExpExecArray | null;
  while ((match = digitRe.exec(withoutDates)) !== null) {
    const token = match[1];
    if (!token) continue;
    const start = match.index;
    const end = start + token.length;
    const before = withoutDates.slice(Math.max(0, start - 24), start);
    const after = withoutDates.slice(end, Math.min(withoutDates.length, end + 20));

    // Ignore formatted currency / comma-decimal amounts like 4,380 or 4.380 (handled by EUR gate).
    if (/[.,]\s*$/.test(before) || /^\s*[.,]\d/.test(after)) continue;
    if (SAFE_UNIT_AFTER_4DIGIT.test(after)) continue;
    if (SAFE_BRAND_OR_LABEL_BEFORE_4DIGIT.test(before)) continue;

    // 4-digit years 1990..2099 are safe unless accompanied by code/pin keywords (already caught above).
    if (token.length === 4) {
      const numeric = Number(token);
      if (numeric >= 1990 && numeric <= 2099) continue;
      // 4-digit bare number near lock/door/box/gate/enter/use is treated as a PIN/code.
      if (/\b(?:door|lock|box|gate|enter|open|keypad|key|unlock|access|wifi)\b/i.test(before + ' ' + after)) {
        return true;
      }
      continue;
    }

    // 5-digit German/Austrian postal code followed by a capitalized city name (e.g., 12047 Berlin)
    if (token.length === 5 && /^\s+[A-ZÄÖÜ][a-zäöüß]+/.test(after)) {
      continue;
    }

    // Any other bare 5-8 digit numeric sequence looks like a PIN, access code, or account number.
    return true;
  }

  return false;
}

function hasPersonalNameWithEurQuote(text: string): boolean {
  if (!EUR_AMOUNT_RE.test(text)) return false;

  if (PERSONAL_TITLE_OR_ROLE_RE.test(text)) return true;

  // Check for capitalized Firstname Lastname (excluding common operational bigrams)
  const matches = text.matchAll(new RegExp(PERSONAL_FULL_NAME_RE.source, 'gu'));
  for (const m of matches) {
    const phrase = m[0].trim().toLowerCase();
    if (!NON_NAME_CAPITALIZED_BIGRAMS.has(phrase)) {
      return true;
    }
  }

  // Also flag explicit vendor/repair cost quotes in EUR (cost quotes are staff-private, not reusable KB!)
  if (QUOTE_CONTEXT_RE.test(text)) return true;

  return false;
}

export function inferTargetLayerFromScope(scope: ParentTicket['scope']): KbTargetLayer {
  switch (scope) {
    case 'reservation':
    case 'unit':
      return 'unit';
    case 'building':
      return 'building';
    case 'owner':
      return 'property';
    case 'city':
    case 'supplier':
    case 'portfolio':
      return 'city';
  }
}

export interface DeterministicKbGateResult {
  qualityGate: KbUpdateDraft['qualityGate'];
  contentSufficient: boolean;
}

/**
 * Deterministic PII, secret, vagueness, and contradiction gate for KB write-back drafts.
 * Honest provenance: always reports `engine: 'deterministic-kb-gate-v1'`.
 */
export function evaluateKbQualityDeterministic(
  ticket: ParentTicket,
  input: { title: string; proposedContent: string; rationale?: string }
): DeterministicKbGateResult {
  const combined = [input.title, input.proposedContent, input.rationale ?? ''].join('\n');
  const trimmedContent = input.proposedContent.trim();
  const notes: string[] = [];

  let piiClean = true;
  let contradictionFree = true;
  let contentSufficient = true;

  // 1. Email detection
  if (EMAIL_RE.test(combined)) {
    piiClean = false;
    notes.push('PII detected: remove email addresses before publishing to the knowledge base.');
  }

  // 2. Phone number detection
  if (INTL_PHONE_RE.test(combined) || LOCAL_PHONE_RE.test(combined)) {
    piiClean = false;
    notes.push('PII detected: remove personal or direct phone numbers before publishing.');
  }

  // 3. 4-8 digit access/PIN codes
  if (
    ACCESS_CODE_CONTEXT_BEFORE_RE.test(combined) ||
    ACCESS_CODE_CONTEXT_AFTER_RE.test(combined) ||
    KEYPAD_SEQUENCE_RE.test(combined) ||
    hasStandaloneAccessDigits(combined)
  ) {
    piiClean = false;
    notes.push('Secret/access code detected: never store 4-8 digit PINs, keypad codes, or door codes in KB.');
  }

  // 4. API keys / tokens / credentials
  if (SECRET_TOKEN_RE.test(combined)) {
    piiClean = false;
    notes.push('Credential/token detected: remove API keys, bearer tokens, or secrets.');
  }

  // 5. EUR quotes tied to personal names or private vendor cost quotes
  if (hasPersonalNameWithEurQuote(combined)) {
    piiClean = false;
    notes.push('Private financial/PII data detected: remove EUR cost quotes and personal names; generalize the operational procedure.');
  }

  // 6. Empty or vague content check
  const words = trimmedContent.split(/\s+/).filter(Boolean);
  if (trimmedContent.length < 25 || words.length < 5 || VAGUE_CONTENT_RE.test(trimmedContent)) {
    contentSufficient = false;
    notes.push('Content is too brief or vague: describe clear, reusable troubleshooting or operational guidance (at least 25 characters and 5 words).');
  }

  // 7. Contradiction check against ticket.conflictWarnings
  const lowerContent = trimmedContent.toLowerCase();
  for (const warning of ticket.conflictWarnings) {
    if (warning.severity === 'info') continue;
    const superseded = warning.supersededValue.trim().toLowerCase();
    const winner = warning.winnerValue.trim().toLowerCase();
    if (
      superseded.length >= 4 &&
      lowerContent.includes(superseded) &&
      (!winner || !lowerContent.includes(winner))
    ) {
      contradictionFree = false;
      notes.push(
        clampText(
          `Potential contradiction on "${warning.field}": draft repeats superseded value "${warning.supersededValue}" without reflecting authoritative value "${warning.winnerValue}".`,
          500
        )
      );
    }
  }

  const passed = piiClean && contradictionFree && contentSufficient;

  if (passed && notes.length === 0) {
    notes.push('Passed deterministic PII, secret, specificity, and contradiction checks; awaiting human approval.');
  }

  const confidence = passed
    ? Math.min(0.92, 0.75 + Math.min(words.length, 40) * 0.004)
    : piiClean
      ? 0.35
      : 0.15;

  return {
    contentSufficient,
    qualityGate: {
      passed,
      piiClean,
      contradictionFree,
      confidence: Number(confidence.toFixed(2)),
      engine: 'deterministic-kb-gate-v1',
      notes: notes.slice(0, 10).map((n) => clampText(n, 500))
    }
  };
}

export function sanitizeAutoDraftText(text: string): string {
  return text
    .replace(EMAIL_GLOBAL_RE, '[redacted-email]')
    .replace(INTL_PHONE_GLOBAL_RE, '[redacted-phone]')
    .replace(LOCAL_PHONE_GLOBAL_RE, '[redacted-phone]')
    .replace(ACCESS_CODE_CONTEXT_BEFORE_GLOBAL_RE, '[redacted-access-code]')
    .replace(ACCESS_CODE_CONTEXT_AFTER_GLOBAL_RE, '[redacted-access-code]')
    .replace(KEYPAD_SEQUENCE_GLOBAL_RE, '[redacted-code]')
    .replace(SECRET_TOKEN_GLOBAL_RE, '[redacted-secret]')
    .replace(EUR_AMOUNT_GLOBAL_RE, '[cost-redacted]')
    .replace(PERSONAL_TITLE_OR_ROLE_GLOBAL_RE, 'stakeholder')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generates a generalized, PII-scrubbed KB proposal from a resolved ticket when `autoDraftKb: true`.
 */
export function buildAutoKbProposalFromTicket(
  ticket: ParentTicket,
  resolutionSummary?: string
): KbProposalInput {
  const targetLayer = inferTargetLayerFromScope(ticket.scope);
  const teamsInvolved = [...new Set(ticket.subTickets.map((s) => s.team))];
  const teamsClause =
    teamsInvolved.length > 0
      ? `Involved teams: ${teamsInvolved.join(', ')}.`
      : 'Handled by Guest Communication.';
  const resolutionClause = resolutionSummary
    ? `Verified resolution: ${sanitizeAutoDraftText(resolutionSummary)}`
    : `Issue resolved under ${ticket.scope} scope for ${ticket.city}. Follow standard verification and guest confirmation steps.`;

  return {
    title: clampText(`Operational guidance: ${sanitizeAutoDraftText(ticket.title)}`, 500),
    proposedContent: clampText(
      `When a similar ${ticket.scope}-level issue occurs in ${ticket.city} (urgency ${ticket.urgency.level}), confirm unit context first and check for any building-wide impact. ${teamsClause} ${resolutionClause}`,
      4_000
    ),
    targetLayer,
    rationale: clampText(`Auto-drafted from resolved ticket ${ticket.id} for human review.`, 500)
  };
}

/**
 * Creates a human-gated `KbUpdateDraft` (ALWAYS starting in `'pending-approval'` status).
 * Runs the deterministic PII/secret/vagueness/contradiction gate first, then optionally invokes
 * an injected async `qualityChecker` (e.g. System-1 quality model in Wave 2).
 *
 * Security invariant: the deterministic PII and contradiction gates act as a hard floor;
 * an external qualityChecker can add restrictions or notes, never bypass deterministic PII blocks.
 */
export async function draftKbUpdateFromTicket(
  ticket: ParentTicket,
  input: KbProposalInput,
  qualityChecker?: KbQualityChecker,
  options: KbDraftFactoryOptions = {}
): Promise<KbUpdateDraft> {
  const now = options.now ?? (() => new Date());
  const idGen = options.idGenerator ?? defaultIdGenerator;

  const targetLayer = input.targetLayer ?? inferTargetLayerFromScope(ticket.scope);
  const title = clampText(input.title.trim() || `Knowledge update from ${ticket.id}`, 500);
  const proposedContent = clampText(input.proposedContent.trim() || ' ', 4_000);
  const rationale = clampText(
    input.rationale?.trim() || `Proposed from resolved ticket ${ticket.id} (${ticket.scope} scope).`,
    500
  );

  const deterministic = evaluateKbQualityDeterministic(ticket, {
    title,
    proposedContent,
    rationale
  });

  let finalGate: KbUpdateDraft['qualityGate'] = deterministic.qualityGate;

  if (qualityChecker) {
    try {
      const external = await qualityChecker({
        ticket: structuredClone(ticket),
        title,
        proposedContent,
        targetLayer,
        rationale,
        deterministicGate: structuredClone(deterministic.qualityGate)
      });

      const piiClean = deterministic.qualityGate.piiClean && external.piiClean;
      const contradictionFree =
        deterministic.qualityGate.contradictionFree && external.contradictionFree;
      const passed =
        deterministic.qualityGate.passed &&
        external.passed &&
        piiClean &&
        contradictionFree;

      const mergedNotes = [
        ...deterministic.qualityGate.notes,
        ...external.notes
      ]
        .map((n) => clampText(n, 500))
        .filter((n, idx, arr) => n.length > 0 && arr.indexOf(n) === idx)
        .slice(0, 10);

      finalGate = {
        passed,
        piiClean,
        contradictionFree,
        confidence: Math.max(0, Math.min(1, Number(external.confidence.toFixed(2)))),
        engine: clampText(external.engine || 'external-quality-checker', 80),
        notes: mergedNotes
      };
    } catch (err) {
      const fallbackNote = clampText(
        `External quality checker unavailable (${err instanceof Error ? err.message : 'error'}); fell back to deterministic gate.`,
        500
      );
      finalGate = {
        ...deterministic.qualityGate,
        notes: [...deterministic.qualityGate.notes, fallbackNote].slice(0, 10)
      };
    }
  }

  const draft: KbUpdateDraft = {
    id: idGen('kbd'),
    ticketId: ticket.id,
    unitId: ticket.unitId,
    scope: ticket.scope,
    title,
    proposedContent,
    targetLayer,
    rationale,
    qualityGate: finalGate,
    status: 'pending-approval',
    createdAt: now().toISOString()
  };

  return kbUpdateDraftSchema.parse(draft);
}
