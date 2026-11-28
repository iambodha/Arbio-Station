import { z } from 'zod';
import { component } from './registry.js';

/**
 * Identifier rules (ADR 0005):
 * - `<prefix>_<body>`: minted by Station (server or a Station client such as voice/web for
 *   turn and utterance ids). Body: 8-40 chars of [0-9a-z] (lower-case ULID recommended).
 * - `<prefix>-<body>`: mastered by an external system of record (PMS / Arbio data pack) and
 *   passed through unchanged. Body: 6-64 chars of [0-9A-Za-z].
 * - Legacy `cas-` / `act-` ids from packages/tickets (prefix + 12 hex) stay valid on input
 *   until W3 migrates the case core; new ids are always minted with `_`.
 */
export const ID_PREFIXES = {
  tenant: 'ten',
  guest: 'gst',
  conversation: 'cnv',
  turn: 'trn',
  utterance: 'utt',
  attachment: 'att',
  identityChallenge: 'chl',
  problem: 'prb',
  case: 'cas',
  subticket: 'tsk',
  note: 'nte',
  incident: 'inc',
  action: 'act',
  toolExecution: 'tex',
  approval: 'apr',
  evidence: 'evd',
  evidenceLink: 'evl',
  source: 'src',
  resolution: 'res',
  run: 'run',
  feedback: 'fbk',
  event: 'evt',
  job: 'job',
  followup: 'fup',
  notification: 'ntf',
  guestRequest: 'req',
  handoff: 'hnd',
  savedView: 'vw',
  learningSuggestion: 'sug',
  intake: 'itk',
} as const;
export type IdKind = keyof typeof ID_PREFIXES;

const MINTED_BODY = '[0-9a-z]{8,40}';
const mintedPattern = (prefix: string) => new RegExp(`^${prefix}_${MINTED_BODY}$`);

const minted = (id: string, prefix: string, what: string) =>
  component(
    id,
    z.string().regex(mintedPattern(prefix)),
    `${what}. Station-minted id: "${prefix}_" + 8-40 chars [0-9a-z].`,
  );

const external = (id: string, prefixes: readonly string[], what: string) =>
  component(
    id,
    z.string().regex(new RegExp(`^(?:${prefixes.join('|')})-[0-9A-Za-z]{6,64}$`)),
    `${what}. Mastered by the system of record (PMS / data pack): "${prefixes.join('|')}-" + 6-64 chars [0-9A-Za-z].`,
  );

/** Station-minted id with the legacy packages/tickets form (`cas-` + 12 hex) still accepted. */
const mintedOrLegacy = (id: string, prefix: string, what: string) =>
  component(
    id,
    z.string().regex(new RegExp(`^(?:${prefix}_${MINTED_BODY}|${prefix}-[0-9a-f]{12})$`)),
    `${what}. "${prefix}_" + 8-40 chars [0-9a-z]; legacy "${prefix}-" + 12 hex accepted until the case-core migration.`,
  );

export const TenantIdSchema = minted('TenantId', 'ten', 'Tenant (workspace) id');
export const GuestIdSchema = minted('GuestId', 'gst', 'Guest id');
export const ConversationIdSchema = minted('ConversationId', 'cnv', 'Conversation id');
export const TurnIdSchema = minted(
  'TurnId',
  'trn',
  'Conversation turn id, minted by the client that captured the turn (stable across retries)',
);
export const UtteranceIdSchema = minted(
  'UtteranceId',
  'utt',
  'Assistant utterance id for delivery receipts (minted by the speaking client)',
);
export const AttachmentIdSchema = minted('AttachmentId', 'att', 'Attachment id');
export const IdentityChallengeIdSchema = minted(
  'IdentityChallengeId',
  'chl',
  'Identity challenge id',
);
export const ProblemIdSchema = minted('ProblemId', 'prb', 'Problem instance id');
export const CaseIdSchema = mintedOrLegacy('CaseId', 'cas', 'Case id');
export const SubticketIdSchema = mintedOrLegacy('SubticketId', 'tsk', 'Subticket id');
export const NoteIdSchema = mintedOrLegacy('NoteId', 'nte', 'Internal note id');
export const IncidentIdSchema = minted('IncidentId', 'inc', 'Incident id');
export const ActionIdSchema = mintedOrLegacy('ActionId', 'act', 'Action id');
export const ToolExecutionIdSchema = minted('ToolExecutionId', 'tex', 'Tool execution attempt id');
export const ApprovalIdSchema = minted('ApprovalId', 'apr', 'Approval id');
export const EvidenceIdSchema = minted('EvidenceId', 'evd', 'Evidence item id');
export const EvidenceLinkIdSchema = minted('EvidenceLinkId', 'evl', 'Evidence link id');
export const SourceIdSchema = minted(
  'SourceId',
  'src',
  'Source record id (an immutable original: conversation, repair, policy, knowledge, receipt, ...)',
);
export const ResolutionIdSchema = minted('ResolutionId', 'res', 'Resolution id');
export const RunIdSchema = minted('RunId', 'run', 'Agent run id');
export const FeedbackIdSchema = minted('FeedbackId', 'fbk', 'Feedback id');
export const EventIdSchema = minted('EventId', 'evt', 'Domain event id');
export const JobIdSchema = minted('JobId', 'job', 'Durable job id');
export const FollowupIdSchema = minted('FollowupId', 'fup', 'Scheduled follow-up id');
export const NotificationIdSchema = minted('NotificationId', 'ntf', 'Guest notification id');
export const GuestRequestIdSchema = minted('GuestRequestId', 'req', 'Guest stay request id');
export const HandoffIdSchema = minted('HandoffId', 'hnd', 'Human handoff id');
export const SavedViewIdSchema = minted('SavedViewId', 'vw', 'Saved operations-table view id');
export const LearningSuggestionIdSchema = mintedOrLegacy(
  'LearningSuggestionId',
  'sug',
  'Learning suggestion id',
);
export const IntakeIdSchema = minted('IntakeId', 'itk', 'Intake receipt id');

export const ReservationIdSchema = external('ReservationId', ['rsv'], 'Reservation id');
export const UnitIdSchema = external('UnitId', ['unt'], 'Unit (apartment) id');
export const PropertyIdSchema = external(
  'PropertyId',
  ['cty', 'prp', 'bld'],
  'Property-hierarchy node id (city, property or building)',
);
export const BuildingIdSchema = external('BuildingId', ['bld'], 'Building id');
export const DeviceIdSchema = external(
  'DeviceId',
  ['sml', 'dev'],
  'Device id (smart lock, sensor, ...)',
);

export const StaffIdSchema = component(
  'StaffId',
  z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/),
  'Staff member id (directory slug, e.g. lena.hartmann).',
);
export const TeamIdSchema = component(
  'TeamId',
  z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  'Team id (e.g. guest_comm_de_at, property_management_de, central_ops). The tenant configures its teams.',
);
export const AdapterIdSchema = component(
  'AdapterId',
  z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
  'Integration adapter id, "<capability>.<provider>", e.g. pms.arbio_pack, comms.twilio.',
);
export const ToolIdSchema = component(
  'ToolId',
  z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
  'Tool id, "<capability>.<verb_object>", e.g. comms.send_guest_message.',
);

/** Correlates one request / turn / job chain across services (X-Request-Id compatible). */
export const CorrelationIdSchema = component(
  'CorrelationId',
  z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  'Correlation id carried from the first request through planner, jobs and adapters.',
);
export const IdempotencyKeySchema = component(
  'IdempotencyKey',
  z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/),
  'Client-chosen idempotency key (Idempotency-Key header).',
);
/** Opaque pagination cursor (`?cursor=`). */
export const PageCursorSchema = component(
  'PageCursor',
  z.string().regex(/^[A-Za-z0-9_-]{1,512}$/),
  'Opaque pagination cursor. Pass back unchanged.',
);
/** Opaque, monotonic position in an event stream (SSE `id`, Last-Event-ID). */
export const StreamCursorSchema = component(
  'StreamCursor',
  z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  'Opaque monotonic event-stream position. Used as SSE id and Last-Event-ID.',
);

export type TenantId = z.infer<typeof TenantIdSchema>;
export type GuestId = z.infer<typeof GuestIdSchema>;
export type ConversationId = z.infer<typeof ConversationIdSchema>;
export type TurnId = z.infer<typeof TurnIdSchema>;
export type UtteranceId = z.infer<typeof UtteranceIdSchema>;
export type AttachmentId = z.infer<typeof AttachmentIdSchema>;
export type ProblemId = z.infer<typeof ProblemIdSchema>;
export type CaseId = z.infer<typeof CaseIdSchema>;
export type SubticketId = z.infer<typeof SubticketIdSchema>;
export type IncidentId = z.infer<typeof IncidentIdSchema>;
export type ActionId = z.infer<typeof ActionIdSchema>;
export type ToolExecutionId = z.infer<typeof ToolExecutionIdSchema>;
export type ApprovalId = z.infer<typeof ApprovalIdSchema>;
export type EvidenceId = z.infer<typeof EvidenceIdSchema>;
export type SourceId = z.infer<typeof SourceIdSchema>;
export type ResolutionId = z.infer<typeof ResolutionIdSchema>;
export type RunId = z.infer<typeof RunIdSchema>;
export type FeedbackId = z.infer<typeof FeedbackIdSchema>;
export type EventId = z.infer<typeof EventIdSchema>;
export type ReservationId = z.infer<typeof ReservationIdSchema>;
export type UnitId = z.infer<typeof UnitIdSchema>;
export type PropertyId = z.infer<typeof PropertyIdSchema>;
export type StaffId = z.infer<typeof StaffIdSchema>;
export type TeamId = z.infer<typeof TeamIdSchema>;
export type ToolId = z.infer<typeof ToolIdSchema>;
export type AdapterId = z.infer<typeof AdapterIdSchema>;
export type CorrelationId = z.infer<typeof CorrelationIdSchema>;
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;
export type StreamCursor = z.infer<typeof StreamCursorSchema>;

/** True when `id` is a well-formed Station-minted id of `kind` (not legacy, not external). */
export const isMintedId = (kind: IdKind, id: string): boolean =>
  mintedPattern(ID_PREFIXES[kind]).test(id);
