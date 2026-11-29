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
import type {
  AddNoteRequest,
  AgentActivityItem,
  AgentSummary,
  Attachment,
  ChangeStatusRequest,
  Conversation,
  ConversationSummary,
  ConversationUpsert,
  ConversationUpsertResult,
  CreateTicketRequest,
  EnrollmentInfo,
  EnrollmentTotp,
  GuestAccess,
  GuestGuide,
  GuestLink,
  GuestLinkInfo,
  GuestNotification,
  GuestReportRequest,
  GuestReportResult,
  GuestRequest,
  GuestStay,
  GuestTicketDetail,
  GuestTickets,
  JoinGrant,
  Paged,
  ReservationQuery,
  ReservationSummary,
  StaffDirectory,
  TicketCommandResult,
  TicketDetail,
  TicketList,
  TicketQuery,
} from './contracts.js';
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

export interface SignInResult {
  /** True: password accepted, now call verifyTotp (the 2FA challenge cookie is set). */
  readonly twoFactorRedirect?: boolean;
  readonly [k: string]: unknown;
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
    readonly kind: 'key_box' | 'smart_lock_code';
    readonly resourceId: string;
    /** null for key boxes. */
    readonly lockId: string | null;
    readonly code: string;
    /** null when the code has no end (key boxes). */
    readonly validUntil: string | null;
  }[];
}

export interface IntakeResult {
  readonly ticketId: string | null;
  /** The ticket's human number (#1042). Additive. */
  readonly ticketNumber?: number | null;
  readonly duplicate: boolean;
  readonly proposalIds: readonly string[];
}

/** @deprecated Demo routes are removed from the product (docs/product/ARCHITECTURE.md). */
export interface DemoAdvanceReport {
  readonly [k: string]: unknown;
}

/** Query string for GET lists: arrays become repeated keys, undefined is dropped. */
export const toQuery = (q: object): string => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const item of v) sp.append(k, String(item));
    else sp.set(k, String(v));
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
};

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
      /** Step 2: the 6-digit TOTP code → the 2FA-verified session cookie. */
      verifyTotp: (code: string) => post<unknown>('/auth/two-factor/verify-totp', { code }),
      getSession: () => get<unknown>('/auth/get-session'),
      signOut: () => post<unknown>('/auth/sign-out'),
    },
    me: () => get<{ actor: StaffActorView }>('/me'),
    inbox: () => get<{ cards: DecisionCard[] }>('/inbox'),
    /** Station as a teammate: what it did on its own and what waits for you. */
    agentSummary: () => get<AgentSummary>('/agent/summary'),
    agentActivity: (limit = 30) =>
      get<{ items: AgentActivityItem[] }>(`/agent/activity?limit=${limit}`),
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
    guestLink: (reservationId: string) => post<GuestLink>('/guest-links', { reservationId }),
    guestLinks: (reservationId: string) =>
      get<{ links: GuestLinkInfo[] }>(`/guest-links${toQuery({ reservationId })}`),
    revokeGuestLink: (linkId: string) => post<GuestLinkInfo>(`/guest-links/${enc(linkId)}/revoke`),

    // ---- v1 product surface (docs/product/CONTRACTS.md) ----
    directory: () => get<StaffDirectory>('/staff/directory'),
    reservations: (q: ReservationQuery = {}) =>
      get<Paged<ReservationSummary>>(`/reservations${toQuery(q)}`),
    tickets: (q: TicketQuery = {}) => get<TicketList>(`/tickets${toQuery(q)}`),
    ticketDetail: (id: string) => get<TicketDetail>(`/tickets/${enc(id)}/detail`),
    createTicket: (body: CreateTicketRequest) => post<{ ticketId: string }>('/tickets', body),
    addNote: (id: string, body: AddNoteRequest) =>
      post<TicketCommandResult>(`/tickets/${enc(id)}/notes`, body),
    changeStatus: (id: string, body: ChangeStatusRequest) =>
      post<TicketCommandResult>(`/tickets/${enc(id)}/status`, body),
    executeAction: (id: string, actionId: string, result?: string) =>
      post<TicketCommandResult>(
        `/tickets/${enc(id)}/actions/${enc(actionId)}/execute`,
        result === undefined ? {} : { result },
      ),
    uploadAttachment: async (
      ticketId: string,
      file: Blob,
      contentType: string,
      fileName?: string,
    ) =>
      (
        await http<Attachment>({
          method: 'POST',
          path: `/tickets/${enc(ticketId)}/attachments`,
          binary: { data: file, contentType },
          ...(fileName ? { headers: { 'x-file-name': encodeURIComponent(fileName) } } : {}),
        })
      ).data,
    conversations: (q: { active?: boolean; ticketId?: string; cursor?: string } = {}) =>
      get<Paged<ConversationSummary>>(`/conversations${toQuery(q)}`),
    conversation: (id: string) => get<Conversation>(`/conversations/${enc(id)}`),
    joinConversation: (id: string) => post<JoinGrant>(`/conversations/${enc(id)}/join`),
    linkConversation: (ticketId: string, conversationId: string) =>
      post<TicketCommandResult>(`/tickets/${enc(ticketId)}/conversations`, { conversationId }),
    enrollment: {
      info: (token: string) => get<EnrollmentInfo>(`/enrollment/${enc(token)}`),
      setPassword: (token: string, password: string) =>
        post<EnrollmentTotp>(`/enrollment/${enc(token)}/password`, { password }),
      verify: (token: string, code: string) =>
        post<{ ok: true }>(`/enrollment/${enc(token)}/verify`, { code }),
    },
    /** @deprecated Removed from the product; kept only until apps/ops drops the demo bar. */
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
  /** GuestRequestDetails for requests; `text` (≤ 1000) only for an "other" item. */
  readonly details?: Record<string, unknown>;
}

export interface GuestIntentResult {
  readonly accepted: true;
  readonly duplicate: boolean;
  readonly ticketId: string | null;
  /** Additive: for requests, the request as it now stands (instant check, status, timeline). */
  readonly request?: GuestRequest | null;
}

/** Guest-facing template language for request texts. */
export type GuestTextLanguage = 'en' | 'de' | 'it' | 'fr';

export type GuestClient = ReturnType<typeof createGuestClient>;

/** POST /guest/sessions (no token yet): booking reference + last name → a guest token. */
export const signInWithBookingRef = async (
  opts: HttpOptions,
  body: { readonly bookingRef: string; readonly lastName: string },
): Promise<{ readonly reservationId: string; readonly token: string }> =>
  (
    await createHttp(opts, 'omit')<{ reservationId: string; token: string }>({
      method: 'POST',
      path: '/guest/sessions',
      body,
    })
  ).data;

/** Guest app (and the voice server acting for a verified guest). Reservation comes from the token. */
export const createGuestClient = (opts: HttpOptions & { readonly token: string }) => {
  const http = createHttp(
    { ...opts, headers: { ...opts.headers, authorization: `Bearer ${opts.token}` } },
    'omit',
  );
  return {
    status: async () => (await http<GuestStatus>({ method: 'GET', path: '/guest/status' })).data,
    stay: async () => (await http<GuestStay>({ method: 'GET', path: '/guest/stay' })).data,
    access: async () => (await http<GuestAccess>({ method: 'GET', path: '/guest/access' })).data,
    guide: async () => (await http<GuestGuide>({ method: 'GET', path: '/guest/guide' })).data,
    tickets: async () => (await http<GuestTickets>({ method: 'GET', path: '/guest/tickets' })).data,
    ticket: async (id: string) =>
      (
        await http<GuestTicketDetail>({
          method: 'GET',
          path: `/guest/tickets/${encodeURIComponent(id)}`,
        })
      ).data,
    report: async (body: GuestReportRequest) =>
      (await http<GuestReportResult>({ method: 'POST', path: '/guest/reports', body })).data,
    requests: async (lang?: GuestTextLanguage) =>
      (
        await http<{ requests: GuestRequest[] }>({
          method: 'GET',
          path: `/guest/requests${lang ? toQuery({ lang }) : ''}`,
        })
      ).data,
    notifications: async () =>
      (
        await http<{ notifications: GuestNotification[] }>({
          method: 'GET',
          path: '/guest/notifications',
        })
      ).data,
    markNotificationsRead: async (ids: readonly string[]) =>
      (
        await http<{ ok: true }>({
          method: 'POST',
          path: '/guest/notifications/read',
          body: { ids },
        })
      ).data,
    /** Upload a photo before reporting (attach its id to the report). */
    upload: async (file: Blob, contentType: string, fileName?: string) =>
      (
        await http<Attachment>({
          method: 'POST',
          path: '/guest/attachments',
          binary: { data: file, contentType },
          ...(fileName ? { headers: { 'x-file-name': encodeURIComponent(fileName) } } : {}),
        })
      ).data,
    intent: async (body: GuestIntentInput, lang?: GuestTextLanguage) =>
      (
        await http<GuestIntentResult>({
          method: 'POST',
          path: `/guest/intents${lang ? toQuery({ lang }) : ''}`,
          body,
        })
      ).data,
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
    /** Upsert a conversation transcript and summary, linked to its tickets (CONTRACTS.md §4). */
    conversation: async (input: ConversationUpsert) => {
      const rawBody = JSON.stringify(input);
      const headers = { ...(await signIntake(opts.secret, rawBody, opts.now?.() ?? Date.now())) };
      return (
        await http<ConversationUpsertResult>({
          method: 'POST',
          path: '/intake/conversations',
          rawBody,
          headers,
        })
      ).data;
    },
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
