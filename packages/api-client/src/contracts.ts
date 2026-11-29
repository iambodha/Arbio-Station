/**
 * FROZEN PRODUCT CONTRACTS (v1), shared by apps/api (implements), apps/ops, apps/guest and
 * apps/voice (consume). Spec with routes, auth and errors: docs/product/CONTRACTS.md.
 *
 * Changing anything here needs the lead: write the request to docs/product/CONTRACT_REQUESTS.md.
 *
 * Conventions:
 * - JSON is camelCase. Times are ISO-8601 strings with offset (UTC `Z` from the API).
 * - Lists: `{ data: T[], meta: { nextCursor, total } }`. Pass `cursor` back for the next page.
 * - Errors: `{ error: { code, message, issues? } }` (existing API error shape), surfaced by the
 *   client as `ApiClientError` (code, status, message).
 * - Every mutating call that can be retried takes an idempotency key (`intentId`, `requestId`).
 * - Ticket ids are the API's ids. There is no other ticket id anywhere in the product.
 */
import type {
  BuildingView,
  CaseStatus,
  Category,
  DecisionCard,
  GuestFacingStatus,
  IntentKind,
  NextActor,
  Priority,
  StaffRole,
  SubticketStatus,
  TeamId,
  TicketKind,
} from '@arbio-station/tickets';

// ---------------------------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------------------------

export interface ListMeta {
  readonly nextCursor: string | null;
  readonly total: number;
}

export interface Paged<T> {
  readonly data: readonly T[];
  readonly meta: ListMeta;
}

export type Channel = 'voice' | 'chat' | 'guest_app' | 'staff' | 'email' | 'system';

export type ActorType = 'guest' | 'staff' | 'bot' | 'system' | 'external';

export interface ActorRef {
  readonly type: ActorType;
  /** staffId, reservationId, bot id, or null for the system. */
  readonly id: string | null;
  /** Display name: staff name, guest first name, "Station", "System". */
  readonly name: string;
}

export type Locale = 'en' | 'de' | 'it' | 'fr';

// ---------------------------------------------------------------------------------------------
// Staff: directory, reservations (PMS), tickets
// ---------------------------------------------------------------------------------------------

export interface StaffMember {
  readonly staffId: string;
  readonly name: string;
  readonly email: string;
  readonly team: TeamId;
  readonly roles: readonly StaffRole[];
}

export interface TeamSummary {
  readonly teamId: TeamId;
  readonly name: string;
}

/** GET /staff/directory */
export interface StaffDirectory {
  readonly staff: readonly StaffMember[];
  readonly teams: readonly TeamSummary[];
}

/** GET /reservations?q=&unitId=&activeOn=&cursor=&limit= (staff). Read from the PMS adapter. */
export interface ReservationSummary {
  readonly reservationId: string;
  /** Booking-channel reference shown to staff (never a secret). */
  readonly bookingRef: string | null;
  readonly guestName: string;
  readonly guestLanguage: Locale | string;
  readonly unitId: string;
  readonly unitName: string;
  readonly buildingId: string | null;
  readonly checkIn: string;
  readonly checkOut: string;
  readonly status: 'upcoming' | 'in_house' | 'departed' | 'cancelled';
}

export interface ReservationQuery {
  readonly q?: string;
  readonly unitId?: string;
  /** YYYY-MM-DD: reservations in house on that day. */
  readonly activeOn?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

/** Saved views in the operator app. `mine` = assigned to me; `my_team` = my team owns it. */
export type TicketView = 'all' | 'mine' | 'my_team' | 'urgent' | 'waiting_on_guest' | 'overdue';

/** GET /tickets query. All filters are AND-ed; list filters are OR-ed within themselves. */
export interface TicketQuery {
  readonly view?: TicketView;
  readonly status?: readonly CaseStatus[];
  readonly priority?: readonly Priority[];
  readonly team?: readonly TeamId[];
  /** staffIds, or 'unassigned'. */
  readonly assignee?: readonly string[];
  readonly buildingId?: string;
  readonly unitId?: string;
  readonly reservationId?: string;
  /** Free text over title, summary, guest name, unit name and ticket id. */
  readonly q?: string;
  /** Default false: closed/cancelled/merged tickets are hidden unless asked for. */
  readonly includeClosed?: boolean;
  readonly sort?: 'priority' | 'dueAt' | 'updatedAt' | 'createdAt';
  readonly dir?: 'asc' | 'desc';
  readonly cursor?: string;
  /** 1..200, default 50. */
  readonly limit?: number;
}

/** One row of the operations table. Root tickets only (incidents and cases); children via detail. */
export interface TicketRow {
  readonly ticketId: string;
  /** Human ticket number (#1042), stable for the ticket's life. Additive. */
  readonly number?: number;
  readonly kind: Extract<TicketKind, 'incident' | 'case'>;
  readonly title: string;
  readonly category: Category;
  readonly status: CaseStatus;
  readonly priority: Priority;
  readonly priorityReasons: readonly string[];
  readonly owningTeam: TeamId | null;
  readonly assignee: { readonly staffId: string; readonly name: string } | null;
  readonly nextActor: NextActor | null;
  readonly dueAt: string | null;
  /** dueAt < now (server clock). */
  readonly overdue: boolean;
  readonly unitId: string | null;
  readonly unitName: string | null;
  readonly buildingId: string | null;
  readonly reservationId: string | null;
  readonly guestName: string | null;
  /** Where the ticket came from. */
  readonly channel: Channel;
  readonly openChildren: number;
  readonly pendingDecisions: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** GET /tickets response. `viewCounts` counts each saved view for the caller (cheap badges). */
export interface TicketList extends Paged<TicketRow> {
  readonly meta: ListMeta & { readonly viewCounts: Readonly<Record<TicketView, number>> };
}

export type TimelineKind =
  | 'created'
  | 'status'
  | 'priority'
  | 'ownership'
  | 'handover'
  | 'note'
  | 'guest_message'
  | 'guest_notified'
  | 'decision'
  | 'action'
  | 'subticket'
  | 'conversation'
  | 'attachment'
  | 'external'
  | 'other';

/** One event of a ticket, in plain language. Never contains codes (redacted at the source). */
export interface TimelineEntry {
  /** `${streamId}:${seq}`, stable. */
  readonly id: string;
  readonly at: string;
  readonly kind: TimelineKind;
  /** Core event type, e.g. "StatusChanged" (lets the UI translate known types). */
  readonly eventType: string;
  /** English plain-language line, e.g. "Status changed from Open to In progress". */
  readonly label: string;
  /** Optional longer text (a note body, a reason). */
  readonly detail: string | null;
  readonly actor: ActorRef;
  /** Set when the event belongs to a subticket of this ticket. */
  readonly subticketId: string | null;
}

// ---------------------------------------------------------------------------------------------
// Agent feed (additive, docs/product/AGENTIC_UX.md)
// ---------------------------------------------------------------------------------------------

/** GET /agent/summary (staff). */
export interface AgentSummary {
  readonly autoHandledToday: number;
  readonly waitingForYou: number;
  /** Share of decided proposals confirmed unchanged in the last 7 days (0..1), null if none. */
  readonly confirmedRate7d: number | null;
  readonly proposals7d: number;
  readonly learnedRules: number;
}

export type AgentActivityKind =
  | 'auto_done'
  | 'proposed'
  | 'confirmed'
  | 'changed'
  | 'rejected'
  | 'learned'
  | 'opened';

/** One line of GET /agent/activity?limit=30 (staff), newest first. */
export interface AgentActivityItem {
  readonly id: string;
  readonly at: string;
  readonly ticketId: string | null;
  readonly ticketTitle: string | null;
  readonly kind: AgentActivityKind;
  /** One plain sentence. */
  readonly text: string;
  readonly actor: { readonly type: 'agent' | 'staff' | 'guest' | 'system'; readonly name: string };
}

export interface TranscriptTurn {
  readonly id: string;
  readonly at: string;
  readonly speaker: 'guest' | 'station' | 'staff';
  /** Staff speaker name when speaker = 'staff'. */
  readonly speakerName: string | null;
  readonly text: string;
  /** Text in the language it was spoken, when it was translated. */
  readonly originalText: string | null;
  readonly language: string | null;
}

export interface ConversationSummary {
  readonly conversationId: string;
  readonly channel: 'voice' | 'chat';
  readonly status: 'active' | 'ended';
  readonly reservationId: string | null;
  readonly unitId: string | null;
  readonly guestName: string | null;
  readonly language: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  /** Short summary written by the voice server at the end (or the latest one while active). */
  readonly summary: string | null;
  readonly ticketIds: readonly string[];
  /** Who is in the session now: the AI, or a staff member who took over. */
  readonly handledBy:
    | { readonly kind: 'ai' }
    | { readonly kind: 'staff'; readonly staffId: string; readonly name: string };
}

export interface Conversation extends ConversationSummary {
  readonly turns: readonly TranscriptTurn[];
  /** GET URL for the recording (staff only), when RECORD_SESSIONS was on. */
  readonly recordingUrl: string | null;
}

export interface Attachment {
  readonly attachmentId: string;
  readonly ticketId: string | null;
  readonly kind: 'photo' | 'file';
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly fileName: string | null;
  /** Relative URL on the API: GET it with the same auth that can read the ticket. */
  readonly url: string;
  readonly uploadedBy: ActorRef;
  readonly uploadedAt: string;
}

export interface SubticketView {
  readonly ticketId: string;
  readonly title: string;
  readonly status: SubticketStatus;
  readonly priority: Priority;
  readonly owningTeam: TeamId | null;
  readonly assignee: { readonly staffId: string; readonly name: string } | null;
  readonly dueAt: string | null;
  readonly nextActor: NextActor | null;
}

export interface ActionView {
  readonly actionId: string;
  readonly type: string;
  readonly label: string;
  readonly state: 'proposed' | 'approved' | 'rejected' | 'executed';
  readonly tier: 'safe_auto' | 'one_tap' | 'human_only';
  readonly amountEur: number | null;
  readonly proposedAt: string;
  readonly decidedAt: string | null;
  readonly executedAt: string | null;
  /** True when a person can execute it now (POST /tickets/:id/actions/:actionId/execute). */
  readonly executable: boolean;
}

/** Evidence the planner used for a proposal (data-pack records, conversations, attachments). */
export interface EvidenceItem {
  readonly id: string;
  readonly kind:
    | 'conversation'
    | 'attachment'
    | 'reservation'
    | 'unit'
    | 'knowledge'
    | 'job'
    | 'lock'
    | 'email'
    | 'other';
  readonly title: string;
  readonly excerpt: string | null;
  /** Reference the UI can open: a conversationId, attachmentId or PMS resource id. */
  readonly ref: string;
}

export interface GuestContext {
  readonly reservationId: string;
  readonly bookingRef: string | null;
  readonly guestName: string;
  readonly language: string;
  readonly checkIn: string;
  readonly checkOut: string;
  readonly unitId: string;
  readonly unitName: string;
  readonly buildingId: string | null;
  /** Contact details only for staff (never shown in the guest app or sent to an LLM). */
  readonly email: string | null;
  readonly phone: string | null;
}

/** What the caller may do on this ticket now (drives the buttons). */
export type TicketCommand =
  | 'claim'
  | 'release'
  | 'handover'
  | 'accept'
  | 'decline'
  | 'escalate'
  | 'note'
  | 'status'
  | 'close';

/** GET /tickets/:id */
export interface TicketDetail {
  readonly row: TicketRow;
  readonly summary: string;
  readonly parentId: string | null;
  readonly children: readonly SubticketView[];
  readonly actions: readonly ActionView[];
  /** Open decision cards for this ticket that the caller may decide (same shape as /inbox). */
  readonly decisions: readonly DecisionCard[];
  readonly evidence: readonly EvidenceItem[];
  readonly timeline: readonly TimelineEntry[];
  readonly conversations: readonly ConversationSummary[];
  readonly attachments: readonly Attachment[];
  readonly guests: readonly GuestContext[];
  /** Status values this ticket may move to now (for the status menu). */
  readonly allowedStatuses: readonly CaseStatus[];
  readonly allowedCommands: readonly TicketCommand[];
}

/** POST /tickets (staff creates a ticket by hand). */
export interface CreateTicketRequest {
  /** Idempotency key. */
  readonly requestId: string;
  readonly title: string;
  readonly description: string;
  readonly category: Category;
  /** Optional: the core still applies its priority floors. */
  readonly priority?: Priority;
  /** At least one of reservationId / unitId / buildingId. */
  readonly reservationId?: string;
  readonly unitId?: string;
  readonly buildingId?: string;
  readonly owningTeam?: TeamId;
  readonly attachmentIds?: readonly string[];
}

export interface TicketCommandResult {
  readonly ticketId: string;
  readonly nextActor: NextActor | null;
  readonly events: readonly string[];
}

/** POST /tickets/:id/status */
export interface ChangeStatusRequest {
  readonly to: CaseStatus;
  readonly reason: string;
}

/** POST /tickets/:id/notes (internal note, never shown to guests) */
export interface AddNoteRequest {
  readonly text: string;
}

/** POST /guest-links response (staff). `url` is the full guest link (contains the token). */
export interface GuestLink {
  readonly token: string;
  readonly url: string;
  readonly expiresAt: string;
}

/** POST /guest-links/:linkId/revoke and GET /guest-links?reservationId= (staff). */
export interface GuestLinkInfo {
  readonly linkId: string;
  readonly reservationId: string;
  readonly issuedBy: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

// ---------------------------------------------------------------------------------------------
// Staff: live conversations (operator takeover)
// ---------------------------------------------------------------------------------------------

/**
 * POST /conversations/:id/join (staff). The API signs a short grant (VOICE_GRANT_SECRET, ≤ 10
 * min, one session, one staff member). The operator app sends it to the voice server
 * (POST /voice/api/sessions/:sessionId/operator { grant }) to get an operator token for THAT
 * session only. No operator token exists without a staff login.
 */
export interface JoinGrant {
  readonly conversationId: string;
  readonly voiceSessionId: string;
  readonly grant: string;
  readonly expiresAt: string;
}

// ---------------------------------------------------------------------------------------------
// Staff: first-time enrolment (pnpm staff:create gives a one-time link)
// ---------------------------------------------------------------------------------------------

/** GET /enrollment/:token */
export interface EnrollmentInfo {
  readonly email: string;
  readonly name: string;
  readonly expiresAt: string;
}

/** POST /enrollment/:token/password { password } → TOTP secret to scan (shown once). */
export interface EnrollmentTotp {
  readonly totpUri: string;
}

// ---------------------------------------------------------------------------------------------
// Live updates
// ---------------------------------------------------------------------------------------------

/** Live updates: `StreamNotice` / `StreamMessage` in sse.ts (part of this contract). */

// ---------------------------------------------------------------------------------------------
// Guest
// ---------------------------------------------------------------------------------------------

export interface GuideEntry {
  readonly id: string;
  readonly category:
    | 'arrival'
    | 'apartment'
    | 'house_rules'
    | 'facilities'
    | 'technical'
    | 'local'
    | 'departure'
    | 'other';
  readonly title: string;
  readonly body: string;
  readonly language: string;
}

/** GET /guest/stay (guest). Built on the server from the PMS adapter; guest-visible fields only. */
export interface GuestStay {
  readonly reservationId: string;
  readonly guest: {
    readonly firstName: string;
    readonly language: Locale | string;
    readonly guests: number;
  };
  readonly stay: {
    readonly checkIn: string;
    readonly checkOut: string;
    readonly checkInTime: string | null;
    readonly checkOutTime: string | null;
    readonly nights: number;
    readonly status: 'upcoming' | 'in_house' | 'departed';
  };
  readonly unit: {
    readonly unitId: string;
    readonly name: string;
    readonly address: string | null;
    readonly city: string;
    readonly timeZone: string;
    readonly floor: string | null;
    readonly wifi: { readonly ssid: string; readonly password: string } | null;
    readonly checkInSteps: readonly string[];
    readonly houseRules: readonly string[];
    readonly amenities: readonly {
      readonly name: string;
      readonly status: 'ok' | 'out_of_order' | 'unknown';
    }[];
  };
  /** Phone numbers the guest may call (Arbio guest line, 112). */
  readonly contacts: readonly { readonly label: string; readonly phone: string }[];
}

/** GET /guest/access (guest): the guest's own door codes, only inside their validity window. */
export interface GuestAccess {
  readonly codes: readonly {
    readonly kind: 'smart_lock_code';
    readonly label: string;
    readonly code: string;
    readonly validFrom: string;
    readonly validUntil: string;
  }[];
}

/** GET /guest/guide (guest) */
export interface GuestGuide {
  readonly entries: readonly GuideEntry[];
}

/** One ticket as the guest sees it: template text only (core guest view) + the real ticket id. */
export interface GuestTicket {
  readonly ticketId: string;
  /** Reference the guest can quote (#1042). Additive. */
  readonly number?: number;
  readonly category: Category;
  readonly status: GuestFacingStatus;
  readonly headline: string;
  readonly nextStep: string | null;
  readonly timeWindow: { readonly until: string; readonly text: string } | null;
  readonly tips: readonly string[];
  /** The guest must answer something (e.g. confirm the fix, pick a time). */
  readonly question: GuestQuestion | null;
  readonly language: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GuestQuestion {
  readonly kind: 'confirm_fixed' | 'confirm_move' | 'other';
  readonly text: string;
  /** Intent kinds the guest app sends as the answer. */
  readonly answers: readonly { readonly label: string; readonly intent: IntentKind }[];
}

/** GET /guest/tickets (guest) and GET /guest/status (kept: tickets + backupCodeReady). */
export interface GuestTickets {
  readonly reservationId: string;
  readonly tickets: readonly GuestTicket[];
  readonly backupCodeReady: boolean;
}

/** GET /guest/tickets/:id (guest): one ticket with its guest-visible history. */
export interface GuestTicketDetail extends GuestTicket {
  readonly history: readonly {
    readonly at: string;
    readonly status: GuestFacingStatus;
    readonly text: string;
  }[];
  readonly attachments: readonly Attachment[];
}

/** POST /guest/reports (guest reports a problem in the app). */
export interface GuestReportRequest {
  /** Idempotency key, 8..64 chars [A-Za-z0-9_-]. */
  readonly intentId: string;
  readonly category: Category;
  readonly description: string;
  readonly selfHelpTried?: string;
  readonly attachmentIds?: readonly string[];
}

export interface GuestReportResult {
  readonly ticketId: string;
  readonly duplicate: boolean;
}

/** Request kinds the guest app offers (subset of IntentKind the API turns into proposals). */
export type GuestRequestKind =
  | 'guest_requests_late_checkout'
  | 'guest_requests_early_checkin'
  | 'guest_requests_extension'
  | 'guest_requests_item'
  | 'guest_requests_parking'
  | 'guest_requests_cleaning';

/** Items for guest_requests_item (details.item). */
export type GuestRequestItem = 'baby_cot' | 'high_chair' | 'towels' | 'bedding' | 'other';

/** Request details the guest sends and gets back (never free text in responses). */
export interface GuestRequestDetails {
  /** HH:MM: late check-out / early check-in time. */
  readonly requestedTime?: string;
  /** YYYY-MM-DD: new departure (extension), cleaning day, first parking day. */
  readonly requestedDate?: string;
  readonly nights?: number;
  /** YYYY-MM-DD: last parking day. */
  readonly untilDate?: string;
  readonly item?: GuestRequestItem;
}

/**
 * Station's instant, honest answer, from the same feasibility logic as the planner.
 * `text` is a template in the guest's language; `alternative` is another request that works.
 */
export interface GuestRequestCheck {
  readonly outcome: 'possible' | 'partly' | 'not_possible' | 'checking';
  readonly text: string;
  /** "If there is a fee, Arbio tells you before confirming." where Arbio may charge; no amounts. */
  readonly feeNote: string | null;
}

export interface GuestRequestAlternative {
  readonly kind: GuestRequestKind;
  readonly details: GuestRequestDetails;
  /** Button label, e.g. "Ask for 12:30 instead". */
  readonly label: string;
}

export type GuestRequestStatus = 'received' | 'checking' | 'approved' | 'declined' | 'done';

/** GET /guest/requests (guest): requests the guest made and where they stand. */
export interface GuestRequest {
  readonly requestId: string;
  readonly kind: GuestRequestKind;
  readonly ticketId: string | null;
  /** The ticket's number (#1042) once there is a ticket. Additive. */
  readonly ticketNumber?: number | null;
  /** received → checking → approved / declined / done. ('checking' and 'done' are additive.) */
  readonly status: GuestRequestStatus;
  readonly details: GuestRequestDetails;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Additive (all below): templates in the guest's language (?lang=en|de|it|fr). */
  readonly title?: string;
  /** One plain line for the current status. */
  readonly statusText?: string;
  /** Why it was declined (template, never staff text); null otherwise. */
  readonly reason?: string | null;
  readonly check?: GuestRequestCheck | null;
  readonly alternative?: GuestRequestAlternative | null;
  /** One timeline per request, oldest first. */
  readonly timeline?: readonly {
    readonly at: string;
    readonly step: GuestRequestStatus | 'checked';
    readonly text: string;
  }[];
}

/** GET /guest/notifications (guest): what Arbio told the guest, newest first. */
export interface GuestNotification {
  readonly id: string;
  readonly at: string;
  readonly ticketId: string | null;
  readonly kind: 'first_response' | 'update' | 'warning' | 'offer' | 'question' | 'resolution';
  readonly text: string;
  readonly read: boolean;
}

// ---------------------------------------------------------------------------------------------
// Intake from the voice server (HMAC)
// ---------------------------------------------------------------------------------------------

/**
 * POST /intake/conversations (HMAC). Upsert by conversationId: the voice server sends it when a
 * session starts, every time turns are added (append-only by turn id) and when it ends. The API
 * links it to every ticket opened from that conversation and to `ticketIds` given here.
 * Text must already pass the voice code guard (no codes, no Wi-Fi passwords).
 */
export interface ConversationUpsert {
  readonly schemaVersion: 1;
  readonly conversationId: string;
  readonly voiceSessionId: string;
  readonly channel: 'voice' | 'chat';
  readonly status: 'active' | 'ended';
  readonly reservationId: string | null;
  readonly unitId: string | null;
  readonly language: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly summary: string | null;
  readonly turns: readonly TranscriptTurn[];
  readonly ticketIds: readonly string[];
  readonly handledBy: ConversationSummary['handledBy'];
}

export interface ConversationUpsertResult {
  readonly conversationId: string;
  readonly turnsStored: number;
}

export type { BuildingView };
