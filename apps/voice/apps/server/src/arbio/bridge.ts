/**
 * Voice → Arbio API bridge (INTEGRATION.md §4). Server-side only: the intake secret and guest
 * tokens never reach a browser, the LLM, a transcript or a log.
 *
 * - triage extraction → intake.guestCase(GuestCaseInput)
 * - guest statements/requests → intake.intent(Intent) (botId 'bipo', channel 'voice')
 * - status read-back → createGuestClient({ token }).status() (verified conversations only)
 *
 * Bots send intents, never actions.
 */
import {
  createGuestClient,
  createIntakeClient,
  createHttp,
  signIntake,
  type FetchLike,
  type GuestCaseInput,
  type GuestStatus,
  type IntakeClient,
  type IntakeResult,
  type IntentInput,
} from '@arbio-station/api-client';
import type { CaseCategory, CaseIntakePayload, UrgencyLevel } from '@arbio-station/voice-contracts';
import { redactCodes } from './codeGuard.ts';
import type { ConversationLink } from './reservations.ts';

export type CoreCategory = GuestCaseInput['category'];
export type CorePriority = GuestCaseInput['suggestedPriority'];
export type IntentKind = IntentInput['kind'];

export const CATEGORY_MAP: Readonly<Record<CaseCategory, CoreCategory>> = {
  access: 'access',
  'heating-hot-water': 'heating_hot_water',
  electricity: 'power',
  'water-leak': 'water',
  appliance: 'equipment',
  'internet-tv': 'internet',
  cleanliness: 'cleaning',
  supplies: 'item_request',
  'noise-neighbours': 'noise',
  pests: 'pests',
  safety: 'safety',
  booking: 'stay_change',
  billing: 'other',
  information: 'other',
  other: 'other',
};

export const PRIORITY_MAP: Readonly<Record<UrgencyLevel, CorePriority>> = {
  P0: 'urgent',
  P1: 'high',
  P2: 'medium',
  P3: 'low',
};

const RESERVATION_ID = /^rsv-[0-9a-f]{12}$/;
const clamp = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const clean = (s: string, max: number): string => clamp(redactCodes(s.trim()), max);

const CATEGORY_LABEL: Readonly<Record<CaseCategory, string>> = {
  access: 'Access', 'heating-hot-water': 'Heating / hot water', electricity: 'Electricity',
  'water-leak': 'Water', appliance: 'Appliance', 'internet-tv': 'Internet / TV', cleanliness: 'Cleaning',
  supplies: 'Supplies', 'noise-neighbours': 'Noise', pests: 'Pests', safety: 'Safety', booking: 'Booking',
  billing: 'Billing', information: 'Question', other: 'Guest report',
};

/** Staff-facing text without internal ids, redaction markers or the triage model's filler. */
export const tidyStaffText = (s: string): string =>
  s
    .replace(/\b(?:unt|rsv|bld|prp|sml|slc)-[0-9a-f]{6,}\b/gi, '')
    .replace(/\[code\],?\s*/gi, '')
    .replace(/\bGuest the guest\b/gi, 'The guest')
    .replace(/\bin unit\s*(?=[,.\s])/gi, '')
    .replace(/\s+,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();

/**
 * A short ticket title a person can scan: "Plumbing: clogged sink". Uses the triage
 * subcategory, else the problem phrase after "reported/reports/…", else the category.
 */
export function voiceTitle(category: CaseCategory, subcategory: string | undefined, summary: string): string {
  const label = CATEGORY_LABEL[category] ?? 'Guest report';
  const human = (x: string) => x.replace(/[-_]+/g, ' ').trim().replace(/^./, (ch) => ch.toLowerCase());
  if (subcategory && subcategory.trim()) return clamp(`${label}: ${human(subcategory)}`, 140);
  const m = /\b(?:has reported|reported|reports|is reporting|says|complains? (?:about|that))\s+(?:that\s+)?(?:an?\s+|the\s+)?([^.;\n]{3,90})/i.exec(tidyStaffText(summary));
  if (m?.[1]) return clamp(`${label}: ${m[1].trim().replace(/[,\s]+$/, '')}`, 140);
  return `${label} (voice report)`;
}

/** Maps one triage extraction to the core's strict GuestCaseInput. Null when there is no core reservation. */
export function toGuestCaseInput(
  payload: CaseIntakePayload,
  ids: { conversationId: string; extractionId: string; reservationId: string | null },
): GuestCaseInput | null {
  const reservationId = ids.reservationId ?? payload.case.reservationId ?? null;
  if (!reservationId || !RESERVATION_ID.test(reservationId)) return null;
  const c = payload.case;
  const summary = clean(tidyStaffText(c.summary), 4000);
  const severity = c.guestImpact === 'safety' || c.guestImpact === 'cannot-use' ? 'severe' : c.guestImpact === 'partial-use' ? 'major' : 'minor';
  const guestRequests: NonNullable<GuestCaseInput['guestRequests']> = c.proposedActions
    .map((a) => a.type as string)
    .flatMap((t): NonNullable<GuestCaseInput['guestRequests']> => {
      if (/relocat/.test(t)) return [{ kind: 'relocation' }];
      if (/hotel/.test(t)) return [{ kind: 'hotel' }];
      if (/late[-_]?check/.test(t)) return [{ kind: 'late_checkout' }];
      if (/repair|technician|dispatch/.test(t)) return [{ kind: 'repair' }];
      return [];
    })
    .slice(0, 10);
  return {
    schemaVersion: 1,
    extractionId: ids.extractionId,
    conversationId: ids.conversationId,
    reservationId,
    reportedAt: c.createdAt,
    language: c.language,
    category: CATEGORY_MAP[c.category] ?? 'other',
    title: clean(voiceTitle(c.category, c.subcategory, c.summary), 140),
    summary,
    suggestedPriority: PRIORITY_MAP[c.urgency.level] ?? 'medium',
    symptoms: c.facts.slice(0, 20).map((f) => clean(`${f.key}: ${f.value}`, 500)),
    selfHelpTried: c.attemptedSteps.slice(0, 20).map((s) => clean(s, 500)),
    guestRequests,
    vulnerableGuests: c.urgency.modifiers.includes('vulnerable-guest'),
    reviewThreat: c.urgency.modifiers.includes('review-risk'),
    impact: c.guestImpact === 'none' ? null : { nightsAffected: severity === 'minor' ? 0 : 1, severity },
    confidence: payload.needsHumanTriage ? 0.5 : 0.8,
  };
}

export interface BridgeConfig {
  readonly baseUrl: string;
  readonly secret: string;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
}

export function bridgeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BridgeConfig | null {
  const baseUrl = env['ARBIO_API_URL']?.trim();
  const secret = env['INTAKE_WEBHOOK_SECRET']?.trim();
  if (!baseUrl || !secret) return null;
  return { baseUrl, secret };
}

interface ConversationState {
  link: ConversationLink;
  /** In memory only. Never logged, returned, traced or put into a prompt. */
  guestToken?: string;
  extractions: number;
  intents: number;
  /** Category + priority + title of the last guest case sent: identical re-extractions are not re-sent. */
  lastCaseSignature?: string;
}

export interface ArbioBridge {
  readonly enabled: true;
  readonly intake: IntakeClient;
  setLink(sessionId: string, link: ConversationLink, guestToken?: string): void;
  getLink(sessionId: string): ConversationLink | null;
  isVerified(sessionId: string): boolean;
  /** Verifies a guest token from the guest app and links the session (D5, §4.1). */
  attachGuestToken(sessionId: string, token: string): Promise<{ reservationId: string } | null>;
  sendGuestCase(sessionId: string, payload: CaseIntakePayload): Promise<IntakeResult | null>;
  sendIntent(
    sessionId: string,
    kind: IntentKind,
    extra?: { ticketId?: string; details?: IntentInput['details']; confidence?: number },
  ): Promise<IntakeResult | null>;
  /** Phone promotion: signed POST /intake/guest-token (NEEDS-API), then status read-back works. */
  obtainGuestToken(sessionId: string): Promise<boolean>;
  status(sessionId: string): Promise<GuestStatus | null>;
  forget(sessionId: string): void;
}

export function createArbioBridge(config: BridgeConfig): ArbioBridge {
  const intake = createIntakeClient({
    baseUrl: config.baseUrl,
    secret: config.secret,
    ...(config.fetch ? { fetch: config.fetch } : {}),
    ...(config.now ? { now: config.now } : {}),
  });
  const now = config.now ?? Date.now;
  const states = new Map<string, ConversationState>();
  const state = (sessionId: string): ConversationState => {
    let s = states.get(sessionId);
    if (!s) {
      s = { link: { reservationId: null, verification: 'none', method: 'none' }, extractions: 0, intents: 0 };
      states.set(sessionId, s);
    }
    return s;
  };
  const guest = (token: string) =>
    createGuestClient({ baseUrl: config.baseUrl, token, ...(config.fetch ? { fetch: config.fetch } : {}) });

  return {
    enabled: true,
    intake,
    setLink(sessionId, link, guestToken) {
      const s = state(sessionId);
      s.link = link;
      if (guestToken) s.guestToken = guestToken;
    },
    getLink: (sessionId) => states.get(sessionId)?.link ?? null,
    isVerified: (sessionId) => {
      const s = states.get(sessionId);
      return Boolean(s && s.link.verification === 'verified' && s.guestToken);
    },
    async attachGuestToken(sessionId, token) {
      try {
        const st = await guest(token).status();
        if (!st || typeof st.reservationId !== 'string') return null;
        const s = state(sessionId);
        s.link = { reservationId: st.reservationId, verification: 'verified', method: 'guest_token' };
        s.guestToken = token;
        return { reservationId: st.reservationId };
      } catch {
        return null;
      }
    },
    async sendGuestCase(sessionId, payload) {
      const s = state(sessionId);
      s.extractions += 1;
      const input = toGuestCaseInput(payload, {
        conversationId: sessionId,
        extractionId: `bipo-ext-${sessionId}-${s.extractions}-${payload.idempotencyKey}`.slice(0, 200),
        reservationId: s.link.reservationId,
      });
      if (!input) return null;
      // Triage re-extracts every few turns; each send makes the core record another proposal
      // (another inbox card). Only send when what staff would decide on has changed.
      const signature = `${input.category}|${input.suggestedPriority}|${input.title}`;
      if (signature === s.lastCaseSignature) return null;
      const result = await intake.guestCase(input);
      s.lastCaseSignature = signature;
      return result;
    },
    async sendIntent(sessionId, kind, extra = {}) {
      const s = state(sessionId);
      const reservationId = s.link.reservationId;
      if (!reservationId || !RESERVATION_ID.test(reservationId)) return null;
      // Unverified phone callers may report problems, never ask for access (D7, §4 Backup codes).
      if (kind === 'guest_needs_backup_access' && s.link.verification !== 'verified') return null;
      s.intents += 1;
      const details = extra.details
        ? { ...extra.details, ...(extra.details.text ? { text: clean(extra.details.text, 1000) } : {}) }
        : {};
      return intake.intent({
        schemaVersion: 1,
        intentId: `bipo-${sessionId}-${s.intents}`.slice(0, 200),
        kind,
        channel: 'voice',
        botId: 'bipo',
        reservationId,
        conversationId: sessionId,
        ...(extra.ticketId ? { ticketId: extra.ticketId } : {}),
        occurredAt: new Date(now()).toISOString(),
        details,
        confidence: extra.confidence ?? 0.8,
      });
    },
    async obtainGuestToken(sessionId) {
      const s = state(sessionId);
      if (s.link.verification !== 'verified' || s.link.method !== 'phone_booking_ref_confirmed' || !s.link.reservationId) return false;
      try {
        const res = await requestGuestToken(config, s.link.reservationId);
        s.guestToken = res.token;
        return true;
      } catch {
        return false;
      }
    },
    async status(sessionId) {
      const s = states.get(sessionId);
      if (!s?.guestToken || s.link.verification !== 'verified') return null;
      return guest(s.guestToken).status();
    },
    forget: (sessionId) => {
      states.delete(sessionId);
    },
  };
}

/**
 * Local signed wrapper for `POST /intake/guest-token` (listed in INTEGRATION.md §4, not yet in
 * api-client: NEEDS). Same HMAC scheme as the other intake calls.
 */
export async function requestGuestToken(
  config: BridgeConfig,
  reservationId: string,
): Promise<{ token: string; expiresAt: string }> {
  const http = createHttp({ baseUrl: config.baseUrl, ...(config.fetch ? { fetch: config.fetch } : {}) }, 'omit');
  const rawBody = JSON.stringify({ reservationId, verification: 'phone_booking_ref_confirmed' });
  const headers = { ...(await signIntake(config.secret, rawBody, (config.now ?? Date.now)())) };
  return (await http<{ token: string; expiresAt: string }>({ method: 'POST', path: '/intake/guest-token', rawBody, headers })).data;
}

/** Template text only (headline, nextStep, timeWindow.text). Codes are never part of it. */
export function speakableStatus(status: GuestStatus): { lines: string[]; backupCodeReady: boolean } {
  const lines = status.tickets.slice(0, 3).map((t) =>
    redactCodes([t.headline, t.nextStep, t.timeWindow?.text].filter((x): x is string => typeof x === 'string' && x.length > 0).join(' ')),
  );
  return { lines, backupCodeReady: status.backupCodeReady === true };
}
