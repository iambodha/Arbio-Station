/**
 * The three API audiences, one client each:
 * - staff: browser session cookie (Better Auth) with mandatory TOTP 2FA
 * - guest: `Authorization: Bearer <guest token>` from the QR code / guest link
 * - intake: server-to-server, HMAC-signed (apps/voice, e2e). Intents only, never actions.
 * Shapes: packages/tickets/CONTRACT.md and apps/api/README.md.
 */
import {
  type BuildingView,
  type DecisionCard,
  type ExternalEventInputSchema,
  ExternalEventInputSchema as ExternalEventSchema,
  type GuestCaseInputSchema,
  GuestCaseInputSchema as GuestCaseSchema,
  type GuestView,
  IntentSchema as IntakeIntentSchema,
  type IntentKind,
  type IntentSchema,
  type NextActor,
  type Priority,
  type TeamId,
  type TicketKind,
} from '@arbio-station/tickets';
import type { z } from 'zod';
import { signIntake } from './hmac.js';
import { createHttp, type HttpOptions } from './http.js';

// ---------- response shapes ----------

export interface Health {
  readonly status: 'ok';
  /** True when the API runs with DEMO_MODE=true (show the demo bar). Absent on older APIs. */
  readonly demoMode?: boolean;
}

export interface StaffActorView {
  readonly source: 'staff';
  readonly staffId: string;
  readonly team: TeamId;
  readonly roles?: readonly string[];
  readonly [k: string]: unknown;
}

export type StaffTwoFactorMethod = 'totp' | 'vonage_email';

export interface SignInResult {
  /** True: password accepted, now complete the 2FA challenge cookie step. */
  readonly twoFactorRedirect?: boolean;
  readonly twoFactorMethods?: readonly StaffTwoFactorMethod[];
  readonly preferredTwoFactorMethod?: StaffTwoFactorMethod;
  readonly [k: string]: unknown;
}

export interface VonageChallengeSentResult {
  readonly sent: true;
  readonly channel: 'email';
  readonly maskedTo: string;
  readonly expiresInSeconds: number;
  readonly resendAfterSeconds: number;
  readonly remainingSends: number;
}

export interface VonageStepUpVerifiedResult {
  readonly verified: true;
  readonly method: 'vonage_email';
  readonly verifiedAt: string;
  readonly expiresAt: string;
}

export interface DecisionRequest {
  readonly cardId: string;
  readonly outcome: 'confirm' | 'choose_alternative' | 'edit' | 'reject';
  readonly optionId?: string;
  readonly edits?: readonly {
    path: string;
    from: string | number | boolean | null;
    to: string | number | boolean | null;
  }[];
  readonly reason?: string;
}

export type DecisionResult =
  | {
      readonly cardId: string;
      readonly ok: true;
      readonly decisionId: string;
      readonly ticketId: string;
      readonly denials: readonly { readonly rule: string; readonly reason: string }[];
    }
  | {
      readonly cardId: string;
      readonly ok: false;
      readonly error: { readonly code: string; readonly message: string };
    };

export interface TicketChildSummary {
  readonly ticketId: string;
  readonly kind: TicketKind;
  readonly title: string;
  readonly status: string;
  readonly priority: Priority;
  readonly owningTeam: TeamId | null;
  readonly assignee: string | null;
  readonly dueAt: string | null;
  readonly nextActor: NextActor | null;
  /** Plain-text reasons from PriorityChanged (may be absent on child summaries). */
  readonly priorityReasons?: readonly string[];
}

export interface TicketTreeResponse {
  readonly ticketId: string;
  readonly kind: TicketKind;
  readonly parentId: string | null;
  readonly nextActor: NextActor | null;
  /** Full snapshot (incident, case or subticket): owningTeam, assignee, blockingChild, priority… */
  readonly ticket: Record<string, unknown>;
  readonly children: readonly TicketChildSummary[];
}

export interface TicketCommandResponse {
  readonly ticketId: string;
  readonly nextActor: NextActor | null;
  readonly events: readonly string[];
}

export interface QueueResponse {
  readonly team: TeamId;
  readonly entries: readonly Record<string, unknown>[];
}

export interface GuestStatus {
  readonly reservationId: string;
  readonly tickets: readonly GuestView[];
  readonly backupCodeReady: boolean;
}

export interface BackupCodes {
  readonly codes: readonly {
    resourceId: string;
    lockId: string;
    code: string;
    validUntil: string;
  }[];
}

export interface IntakeResult {
  readonly ticketId: string | null;
  readonly duplicate: boolean;
  readonly proposalIds: readonly string[];
}

export interface DemoAdvanceReport {
  readonly [k: string]: unknown;
}

// ---------- staff ----------

export type StaffClient = ReturnType<typeof createStaffClient>;

/** Staff UI client. In a browser it sends cookies (credentials: 'include'). */
export const createStaffClient = (opts: HttpOptions) => {
  const http = createHttp(opts, 'include');
  const get = async <T>(path: string) => (await http<T>({ method: 'GET', path })).data;
  const post = async <T>(path: string, body: unknown = {}) =>
    (await http<T>({ method: 'POST', path, body })).data;
  const enc = encodeURIComponent;
  return {
    health: () => get<Health>('/health'),
    auth: {
      /** Step 1: email + password. Enrolled users get `{ twoFactorRedirect: true }`. */
      signIn: (email: string, password: string) =>
        post<SignInResult>('/auth/sign-in/email', { email, password }),
      /** Step 2a (default local demo): 6-digit TOTP code → 2FA-verified session cookie. */
      verifyTotp: (code: string) => post<unknown>('/auth/two-factor/verify-totp', { code }),
      /** Step 2b (Vonage production 2FA): dispatch 6-digit email OTP via Vonage Verify v2. */
      sendVonageOtp: () => post<VonageChallengeSentResult>('/auth/two-factor/vonage/send'),
      /** Step 2b (Vonage production 2FA): verify 6-digit email OTP → 2FA-verified session cookie. */
      verifyVonageOtp: (code: string) => post<unknown>('/auth/two-factor/vonage/verify', { code }),
      /** Step-up 2FA: dispatch in-session Vonage Verify v2 email OTP for sensitive actions. */
      sendVonageStepUp: () =>
        post<VonageChallengeSentResult>('/auth/two-factor/vonage/step-up/send'),
      /** Step-up 2FA: verify in-session Vonage Verify v2 email OTP → 10-minute step-up grant. */
      verifyVonageStepUp: (code: string) =>
        post<VonageStepUpVerifiedResult>('/auth/two-factor/vonage/step-up/verify', { code }),
      getSession: () =>
        get<{ vonage2faEnabled?: boolean; [k: string]: unknown }>('/auth/get-session'),
      signOut: () => post<unknown>('/auth/sign-out'),
    },
    me: () => get<{ actor: StaffActorView }>('/me'),
    inbox: () => get<{ cards: DecisionCard[] }>('/inbox'),
    /** One decision or a batch; resolves for 200, 207 and 422 (read each result's `ok`). */
    decide: async (decisions: DecisionRequest | readonly DecisionRequest[]) => {
      const body = Array.isArray(decisions) ? { decisions } : decisions;
      const r = await http<{ results: DecisionResult[] }>({
        method: 'POST',
        path: '/decisions',
        body,
        okStatuses: [200, 207, 422],
      });
      return r.data;
    },
    queue: () => get<QueueResponse>('/queue'),
    ticket: (id: string) => get<TicketTreeResponse>(`/tickets/${enc(id)}`),
    claim: (id: string) => post<TicketCommandResponse>(`/tickets/${enc(id)}/claim`),
    release: (id: string, reason: string) =>
      post<TicketCommandResponse>(`/tickets/${enc(id)}/release`, { reason }),
    handover: (id: string, body: { toTeam: TeamId; toAssignee?: string; reason: string }) =>
      post<TicketCommandResponse>(`/tickets/${enc(id)}/handover`, body),
    accept: (id: string) => post<TicketCommandResponse>(`/tickets/${enc(id)}/accept`),
    decline: (id: string, reason: string) =>
      post<TicketCommandResponse>(`/tickets/${enc(id)}/decline`, { reason }),
    escalate: (id: string) => post<Record<string, unknown>>(`/tickets/${enc(id)}/escalate`),
    buildings: () => get<{ buildings: BuildingView[] }>('/buildings'),
    building: (id: string) => get<BuildingView>(`/buildings/${enc(id)}`),
    guestLink: (reservationId: string) =>
      post<{ token: string; expiresAt: string }>('/guest-links', { reservationId }),
    demo: {
      reset: () => post<{ now: string; tickets: number }>('/demo/reset'),
      advance: (until: string) => post<DemoAdvanceReport>('/demo/advance', { until }),
    },
  };
};

// ---------- guest ----------

export interface GuestIntentInput {
  readonly intentId: string;
  readonly kind: IntentKind;
  readonly ticketId?: string;
  readonly details?: Record<string, unknown>;
}

export interface GuestIntentResult {
  readonly accepted: true;
  readonly duplicate: boolean;
  readonly ticketId: string | null;
}

export type GuestClient = ReturnType<typeof createGuestClient>;

/** Guest app (and the voice server acting for a verified guest). Reservation comes from the token. */
export const createGuestClient = (opts: HttpOptions & { readonly token: string }) => {
  const http = createHttp(
    { ...opts, headers: { ...opts.headers, authorization: `Bearer ${opts.token}` } },
    'omit',
  );
  return {
    status: async () => (await http<GuestStatus>({ method: 'GET', path: '/guest/status' })).data,
    intent: async (body: GuestIntentInput) =>
      (await http<GuestIntentResult>({ method: 'POST', path: '/guest/intents', body })).data,
    /**
     * The one response that carries a code. Show it to the guest on screen only: never put it
     * into an LLM prompt, a transcript, a log or storage.
     */
    backupCode: async () =>
      (await http<BackupCodes>({ method: 'POST', path: '/guest/backup-code', body: {} })).data,
  };
};

// ---------- intake (signed, server-side only) ----------

export type IntentInput = z.input<typeof IntentSchema>;
export type GuestCaseInput = z.input<typeof GuestCaseInputSchema>;
export type ExternalEventInput = z.input<typeof ExternalEventInputSchema>;

export type IntakeClient = ReturnType<typeof createIntakeClient>;

/** HMAC-signed intake. Validates with the core's strict Zod schemas before sending. */
export const createIntakeClient = (
  opts: HttpOptions & { readonly secret: string; readonly now?: () => number },
) => {
  const http = createHttp(opts, 'omit');
  const send = async (path: string, value: unknown) => {
    const rawBody = JSON.stringify(value);
    const headers = { ...(await signIntake(opts.secret, rawBody, opts.now?.() ?? Date.now())) };
    return (await http<IntakeResult>({ method: 'POST', path, rawBody, headers })).data;
  };
  return {
    intent: async (input: IntentInput) => send('/intake/intent', IntakeIntentSchema.parse(input)),
    guestCase: async (input: GuestCaseInput) =>
      send('/intake/guest-case', GuestCaseSchema.parse(input)),
    externalEvent: async (input: ExternalEventInput) =>
      send('/intake/external-event', ExternalEventSchema.parse(input)),
    /**
     * A guest token for a conversation the voice server verified (INTEGRATION.md §4).
     * Keep it in memory for that session only: never log it, return it or put it in a prompt.
     */
    guestToken: async (input: {
      readonly reservationId: string;
      readonly verification: 'web_guest_token' | 'phone_booking_ref_confirmed';
    }) => {
      const rawBody = JSON.stringify({
        reservationId: input.reservationId,
        verification: input.verification,
      });
      const headers = { ...(await signIntake(opts.secret, rawBody, opts.now?.() ?? Date.now())) };
      return (
        await http<{ token: string; expiresAt: string }>({
          method: 'POST',
          path: '/intake/guest-token',
          rawBody,
          headers,
        })
      ).data;
    },
  };
};
