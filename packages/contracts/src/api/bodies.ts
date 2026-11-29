import { z } from 'zod';
import { ActorSchema } from '../actor.js';
import { AgentModeSchema, CancellationReasonSchema, CaseStateSchema } from '../case-state.js';
import { ActionSchema, ApprovalSchema, ToolExecutionSchema } from '../entities/action.js';
import {
  AgentRunPurposeSchema,
  AgentRunStatusSchema,
  FeedbackCategorySchema,
  FeedbackTargetSchema,
  ResolutionSchema,
} from '../entities/agent.js';
import {
  CaseSchema,
  FollowupSchema,
  IncidentSchema,
  LinkReasonCodeSchema,
  PrioritySchema,
  ProblemCategorySchema,
  ProblemSchema,
} from '../entities/case.js';
import {
  AttachmentSchema,
  ConversationCapabilitiesSchema,
  ConversationChannelSchema,
  ConversationSchema,
  ConversationScopeSchema,
  DeliveryEventSchema,
  GuestSignalSchema,
  HandoffSchema,
} from '../entities/conversation.js';
import { PropertySchema, ReservationSchema, UnitSchema } from '../entities/stay.js';
import { EscalationReasonSchema } from '../escalation.js';
import {
  ActionIdSchema,
  AdapterIdSchema,
  ApprovalIdSchema,
  AttachmentIdSchema,
  BuildingIdSchema,
  CaseIdSchema,
  ConversationIdSchema,
  DeviceIdSchema,
  EventIdSchema,
  EvidenceIdSchema,
  IntakeIdSchema,
  LearningSuggestionIdSchema,
  ProblemIdSchema,
  PropertyIdSchema,
  ReservationIdSchema,
  RunIdSchema,
  SavedViewIdSchema,
  StaffIdSchema,
  StreamCursorSchema,
  TeamIdSchema,
  TenantIdSchema,
  ToolIdSchema,
  TurnIdSchema,
  UnitIdSchema,
} from '../ids.js';
import {
  JsonObjectSchema,
  LanguageTagSchema,
  LocalDateSchema,
  LocalTimeSchema,
  UtcTimestampSchema,
} from '../primitives.js';
import {
  GuestCaseSchema,
  GuestReplyKindSchema,
  GuestRequestKindSchema,
} from '../projections/guest.js';
import {
  AgentRunSummarySchema,
  GuestActionNoticeSchema,
  OperationsRowSchema,
  OperationsSortSchema,
  OperationsViewSchema,
} from '../projections/staff.js';
import { component } from '../registry.js';
import { RuntimeModeSchema } from '../runtime.js';
import { ScopeSchema } from '../scopes.js';
import { HumanAssertionSchema } from '../tools.js';

/**
 * Request bodies (strict: unknown keys are rejected) and response bodies (open: clients must
 * ignore unknown fields, so additive changes are non-breaking). Naming: `<Verb><Thing>Request`,
 * results `<Thing>` / `<Thing>Result`.
 */

const reason = z.string().min(1).max(1000);
const note = z.string().min(1).max(2000);

// ---------------------------------------------------------------------------------------------
// system / auth / me
// ---------------------------------------------------------------------------------------------

export const HealthSchema = component(
  'Health',
  z.object({
    status: z.literal('ok'),
    runtimeMode: RuntimeModeSchema,
    demo: z.boolean(),
  }),
  'Liveness. Public: also tells every UI whether it runs against a simulation (R-006).',
);

export const ReadinessSchema = component(
  'Readiness',
  z.object({
    status: z.enum(['ready', 'degraded', 'not_ready']),
    checks: z.array(
      z.object({
        name: z.string().max(64).describe('e.g. database, migrations, job_runner, adapters.'),
        status: z.enum(['pass', 'warn', 'fail']),
        detail: z.string().max(500).nullable(),
      }),
    ),
  }),
  'Readiness for traffic (load balancer probe). No secrets or provider payloads.',
);

export const SignInEmailRequestSchema = component(
  'SignInEmailRequest',
  z.strictObject({
    email: z.string().min(3).max(320),
    password: z.string().min(12).max(128),
  }),
  'Password step of staff sign-in (Better Auth). A TOTP step always follows.',
);
export const AuthUserSchema = component(
  'AuthUser',
  z.object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    twoFactorEnabled: z.boolean(),
  }),
  'Better Auth user (staff account).',
);
export const TwoFactorMethodSchema = component(
  'TwoFactorMethod',
  z.enum(['totp', 'vonage_email']),
  'Second-factor verification method (authenticator TOTP or Vonage Verify v2 email OTP).',
);
export type TwoFactorMethod = z.infer<typeof TwoFactorMethodSchema>;
export const SignInEmailResponseSchema = component(
  'SignInEmailResponse',
  z.union([
    z
      .object({
        twoFactorRedirect: z.literal(true),
        twoFactorMethods: z.array(TwoFactorMethodSchema),
        preferredTwoFactorMethod: TwoFactorMethodSchema.optional(),
      })
      .describe(
        '2FA-enrolled: no session yet; the twoFactorChallenge cookie is set. Continue with verifyTotp or (when vonage_email is advertised) sendVonageTwoFactor + verifyVonageTwoFactor.',
      ),
    z
      .object({ redirect: z.boolean(), user: AuthUserSchema })
      .describe(
        'Not yet enrolled: a staffSession that is not MFA-verified is set; enrol with enableTwoFactor + verifyTotp.',
      ),
  ]),
  'Password accepted. Session tokens are never echoed in the body (httpOnly cookies only).',
);
export const AuthSessionSchema = component(
  'AuthSession',
  z
    .object({
      session: z.object({
        id: z.string(),
        userId: z.string(),
        expiresAt: UtcTimestampSchema,
        mfaVerified: z.boolean(),
      }),
      user: AuthUserSchema,
    })
    .nullable(),
  'Current Better Auth session (tokens are never echoed; they stay in httpOnly cookies).',
);
export const TwoFactorVerifiedSchema = component(
  'TwoFactorVerified',
  z.object({ user: AuthUserSchema }),
  'TOTP accepted; the session cookie is now MFA-verified.',
);
export const PasswordConfirmationRequestSchema = component(
  'PasswordConfirmationRequest',
  z.strictObject({ password: z.string().min(12).max(128) }),
  'Re-enter the password (2FA enrolment steps).',
);
export const TotpUriSchema = component(
  'TotpUri',
  z.object({ totpURI: z.string().startsWith('otpauth://') }),
  'otpauth:// URI for the authenticator app.',
);
export const VerifyTotpRequestSchema = component(
  'VerifyTotpRequest',
  z.strictObject({ code: z.string().regex(/^\d{6}$/) }),
  'TOTP code. Trusted devices are disabled: every sign-in needs a code.',
);
export const VonageChallengeSentSchema = component(
  'VonageChallengeSent',
  z.object({
    sent: z.literal(true),
    channel: z.literal('email'),
    maskedTo: z.string().min(3).max(320),
    expiresInSeconds: z.number().int().min(1),
    resendAfterSeconds: z.number().int().min(0),
    remainingSends: z.number().int().min(0),
  }),
  'Vonage Verify v2 OTP dispatched; neither the code nor the provider request_id leaves the server.',
);
export type VonageChallengeSent = z.infer<typeof VonageChallengeSentSchema>;
export const VerifyVonageRequestSchema = component(
  'VerifyVonageRequest',
  z.strictObject({ code: z.string().regex(/^\d{6}$/) }),
  '6-digit OTP delivered by Vonage Verify v2. Trusted devices are disabled.',
);
export const VonageStepUpVerifiedSchema = component(
  'VonageStepUpVerified',
  z.object({
    verified: z.literal(true),
    method: z.literal('vonage_email'),
    verifiedAt: UtcTimestampSchema,
    expiresAt: UtcTimestampSchema,
  }),
  'Fresh Vonage Verify v2 step-up confirmation bound to the current staff session.',
);
export type VonageStepUpVerified = z.infer<typeof VonageStepUpVerifiedSchema>;
export const SuccessSchema = component(
  'Success',
  z.object({ success: z.literal(true) }),
  'Generic success acknowledgement.',
);

export const MeSchema = component(
  'Me',
  z.object({
    actor: ActorSchema,
    tenant: z.object({ id: TenantIdSchema, name: z.string().max(200) }),
    scopes: z.array(ScopeSchema),
    runtime: z.object({ mode: RuntimeModeSchema, demo: z.boolean() }),
  }),
  'Who am I: actor, tenant, granted scopes and runtime mode.',
);

export const IssueGuestLinkRequestSchema = component(
  'IssueGuestLinkRequest',
  z.strictObject({ reservationId: ReservationIdSchema }),
  'Issue a guest link for one reservation (Guest Communication or a lead).',
);
export const GuestLinkSchema = component(
  'GuestLink',
  z.object({
    linkId: z.string().min(16),
    token: z.string().min(16).describe('Shown once; never logged. Valid until check-out + 24 h.'),
    expiresAt: UtcTimestampSchema,
  }),
  'An issued guest credential (audited as GuestLinkIssued).',
);

// ---------------------------------------------------------------------------------------------
// conversations (voice / web / staff copilot)
// ---------------------------------------------------------------------------------------------

export const CreateConversationRequestSchema = component(
  'CreateConversationRequest',
  z.strictObject({
    channel: ConversationChannelSchema,
    language: LanguageTagSchema.optional(),
    provider: z
      .strictObject({
        name: z.string().min(1).max(64),
        sessionRef: z.string().min(1).max(200),
      })
      .optional()
      .describe('Transport/session correlation (e.g. voice session id).'),
    caseId: CaseIdSchema.optional().describe('Required for staff_copilot (case-bound).'),
    clientRef: z.string().min(1).max(200).optional(),
    confirmBeforeCase: z
      .boolean()
      .optional()
      .describe(
        'Ask the guest before a reported problem becomes a case (clarification.required, then a consent turn). Safety/emergency reports never wait. Default false.',
      ),
  }),
  'Open a conversation. Scope (tenant/reservation/unit) is derived from credentials, never from the body (V-008).',
);

export const ConversationCreatedSchema = component(
  'ConversationCreated',
  z.object({
    conversation: ConversationSchema,
    capabilities: ConversationCapabilitiesSchema,
    eventsCursor: StreamCursorSchema.describe('Subscribe to /events from here.'),
  }),
  'Conversation plus authoritative scope/capabilities and the stream cursor.',
);

/**
 * What the guest chose in the web report form. These are the guest's own answers, not a client
 * classification: the central planner treats them as evidence (category is a hint, urgency is
 * the guest's stated urgency, never the case priority; policy floors still apply).
 */
export const GuestReportAnswersSchema = component(
  'GuestReportAnswers',
  z.strictObject({
    categoryHint: ProblemCategorySchema.optional().describe('Topic the guest picked (a hint).'),
    urgency: z
      .enum(['emergency', 'urgent', 'today', 'can_wait'])
      .optional()
      .describe('How urgent the guest says it is.'),
    selfHelpTried: z
      .array(z.string().min(1).max(500))
      .max(10)
      .optional()
      .describe('What the guest says they already tried.'),
  }),
  'Structured answers from the guest report form, carried with the raw turn to central triage.',
);

export const SubmitTurnRequestSchema = component(
  'SubmitTurnRequest',
  z.strictObject({
    schemaVersion: z.literal(1),
    turnId: TurnIdSchema.describe('Stable across retries/reconnects.'),
    revision: z.number().int().min(1).describe('Increments when the same turn is corrected.'),
    speaker: z.enum(['guest', 'assistant', 'staff']),
    text: z.strictObject({
      original: z.string().min(1).max(8000),
      language: LanguageTagSchema.optional(),
      translation: z
        .strictObject({
          text: z.string().min(1).max(8000),
          language: LanguageTagSchema,
          provider: z.string().max(64).optional(),
        })
        .optional(),
    }),
    final: z
      .boolean()
      .describe('Partial ASR stays local or is sent with final=false (never planned on).'),
    observedAt: UtcTimestampSchema,
    signal: GuestSignalSchema.optional().describe('Structured UI signal about a named case.'),
    about: z
      .strictObject({ caseId: CaseIdSchema.optional(), problemId: ProblemIdSchema.optional() })
      .optional(),
    audio: z
      .strictObject({
        startMs: z.number().int().min(0),
        endMs: z.number().int().min(0),
        attachmentId: AttachmentIdSchema.optional(),
      })
      .optional(),
    asr: z
      .strictObject({
        provider: z.string().min(1).max(64),
        model: z.string().max(100).optional(),
        confidence: z.number().min(0).max(1).optional(),
      })
      .optional(),
    supersedesRevision: z.number().int().min(1).optional(),
    attachmentIds: z.array(AttachmentIdSchema).max(10).optional(),
    report: GuestReportAnswersSchema.optional().describe(
      'Answers from the guest report form sent with this turn (input for central triage).',
    ),
    trace: z
      .strictObject({
        sessionId: z.string().max(200).optional(),
        providerTurnRef: z.string().max(200).optional(),
        epoch: z.number().int().min(0).optional(),
      })
      .optional(),
  }),
  'One raw conversational turn. Send the original text, never local category/priority/ticket guesses (V-009). Idempotency-Key = "<turnId>:<revision>".',
);

export const TurnAckSchema = component(
  'TurnAck',
  z.object({
    accepted: z.literal(true),
    processing: z
      .enum(['done', 'failed', 'none'])
      .optional()
      .describe('failed: stored but not processed; retry the same turn id/body.'),
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema,
    revision: z.number().int().min(1),
    duplicate: z.boolean().describe('true: this exact turn revision was already accepted.'),
    acceptedAt: UtcTimestampSchema,
    runId: RunIdSchema.nullable().describe('Planner run processing this turn, if one started.'),
    caseIds: z
      .array(CaseIdSchema)
      .describe('Known canonical cases (several for multi-intent turns).'),
    problemIds: z.array(ProblemIdSchema),
    nextCursor: StreamCursorSchema,
    acknowledgement: z
      .object({ text: z.string().max(500), language: LanguageTagSchema })
      .nullable()
      .describe('Safe thing to say now ("Got it, I am looking into it"). Never claims an outcome.'),
  }),
  '202 = durably stored and processing. It does NOT mean a technician was dispatched or an action confirmed.',
);

export const ConversationStatusSchema = component(
  'ConversationStatus',
  z.object({
    conversation: ConversationSchema,
    capabilities: ConversationCapabilitiesSchema,
    cases: z.array(GuestCaseSchema),
    activeRun: z.object({ runId: RunIdSchema, status: AgentRunStatusSchema }).nullable(),
    pendingActions: z.array(GuestActionNoticeSchema),
    handoff: HandoffSchema.nullable(),
    cursor: StreamCursorSchema,
  }),
  'Guest-safe authoritative snapshot for reconnect reconciliation.',
);

export const IdentityChallengeRequestSchema = component(
  'IdentityChallengeRequest',
  z.discriminatedUnion('method', [
    z.strictObject({
      method: z.literal('booking_reference'),
      bookingReference: z.string().min(3).max(100),
      surname: z.string().min(1).max(100),
      callerPhone: z.string().max(40).optional().describe('Hint only; never verifies by itself.'),
    }),
    z.strictObject({
      method: z.literal('arrival_and_surname'),
      arrivalDate: LocalDateSchema,
      surname: z.string().min(1).max(100),
      callerPhone: z.string().max(40).optional(),
    }),
    z.strictObject({
      method: z.literal('guest_link'),
      token: z.string().min(16).max(4000).describe('A guest link token the guest provided.'),
    }),
  ]),
  'Complete a central identity challenge (V-008). Caller-id alone stays unverified.',
);

export const IdentityChallengeResultSchema = component(
  'IdentityChallengeResult',
  z.object({
    verified: z.boolean(),
    scope: ConversationScopeSchema,
    capabilities: ConversationCapabilitiesSchema,
    attemptsRemaining: z.number().int().min(0),
    failureReason: z.enum(['no_match', 'locked', 'outside_stay_window']).nullable(),
  }),
  'Outcome of an identity challenge with the newly authorized scope.',
);

export const CreateAttachmentRequestSchema = component(
  'CreateAttachmentRequest',
  z.strictObject({
    purpose: AttachmentSchema.shape.purpose,
    mediaType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
    sizeBytes: z.number().int().min(1).max(25_000_000),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  'Announce an upload; Station returns a short-lived signed URL (G-007).',
);
export const AttachmentUploadSchema = component(
  'AttachmentUpload',
  z.object({
    attachment: AttachmentSchema,
    upload: z.object({
      method: z.literal('PUT'),
      url: z.string().regex(/^https?:\/\/\S+$/),
      headers: z.record(z.string(), z.string()),
      expiresAt: UtcTimestampSchema,
    }),
  }),
  'Where to PUT the bytes. Turns then reference the attachmentId.',
);
export const AttachmentAccessSchema = component(
  'AttachmentAccess',
  z.object({
    attachment: AttachmentSchema,
    download: z
      .object({ url: z.string().regex(/^https?:\/\/\S+$/), expiresAt: UtcTimestampSchema })
      .nullable()
      .describe('null unless status = available.'),
  }),
  'Attachment metadata plus a short-lived download URL.',
);

export const RecordDeliveryEventsRequestSchema = component(
  'RecordDeliveryEventsRequest',
  z.strictObject({ events: z.array(DeliveryEventSchema).min(1).max(100) }),
  'Playback receipts. Interrupting playback cancels speech, not the underlying work.',
);
export const DeliveryEventsAckSchema = component(
  'DeliveryEventsAck',
  z.object({ accepted: z.number().int().min(0), duplicates: z.number().int().min(0) }),
  'How many delivery events were stored.',
);

export const RequestHandoffRequestSchema = component(
  'RequestHandoffRequest',
  z.strictObject({
    reason: EscalationReasonSchema,
    detail: z.string().max(2000).optional(),
    lastAckedTurnId: TurnIdSchema.optional(),
    lastCursor: StreamCursorSchema.optional(),
    callback: z
      .strictObject({
        channel: z.enum(['phone', 'sms', 'whatsapp', 'email']),
        destination: z.string().max(320).optional(),
      })
      .optional(),
  }),
  'Ask for a human. Central owns the callback task and any pending work.',
);

export const EndConversationRequestSchema = component(
  'EndConversationRequest',
  z.strictObject({
    reason: z.enum(['caller_hung_up', 'completed', 'timeout', 'transferred', 'error']),
    lastAckedTurnId: TurnIdSchema.optional(),
    lastCursor: StreamCursorSchema.optional(),
  }),
  'Close the conversation. Closing a session never resolves a case.',
);

// ---------------------------------------------------------------------------------------------
// cases / problems / incidents
// ---------------------------------------------------------------------------------------------

export const OperationsQuerySchema = component(
  'OperationsQuery',
  z.strictObject({
    view: OperationsViewSchema.optional(),
    state: z.array(CaseStateSchema).optional(),
    priority: z.array(PrioritySchema).optional(),
    category: z.array(ProblemCategorySchema).optional(),
    propertyId: PropertyIdSchema.optional(),
    buildingId: BuildingIdSchema.optional(),
    team: TeamIdSchema.optional(),
    assignee: z
      .union([z.enum(['me', 'unassigned']), StaffIdSchema])
      .optional()
      .describe('"me", "unassigned" or a staff id.'),
    q: z.string().min(1).max(200).optional().describe('Full-text search over title/problem/guest.'),
    sort: OperationsSortSchema.optional(),
    order: z.enum(['asc', 'desc']).optional(),
  }),
  'Operations-table filter state (S-003). Same keys as the GET /v1/cases query (URL-shareable).',
);

export const SavedViewSchema = component(
  'SavedView',
  z.object({
    id: SavedViewIdSchema,
    name: z.string().min(1).max(100),
    query: OperationsQuerySchema,
    shared: z.boolean(),
    builtIn: z.boolean(),
    createdBy: StaffIdSchema.nullable(),
    createdAt: UtcTimestampSchema,
  }),
  'A named operations-table filter.',
);
export const CreateSavedViewRequestSchema = component(
  'CreateSavedViewRequest',
  z.strictObject({
    name: z.string().min(1).max(100),
    query: OperationsQuerySchema,
    shared: z.boolean(),
  }),
  'Save the current filter.',
);

export const CaseCommandResultSchema = component(
  'CaseCommandResult',
  z.object({
    case: CaseSchema,
    eventIds: z.array(EventIdSchema).describe('Events this command appended.'),
  }),
  'Result of a case command: the updated case (ETag = version) and the appended events.',
);

export const EmptyRequestSchema = component(
  'EmptyRequest',
  z.strictObject({}),
  'A command without parameters (send {}).',
);
export const OptionalNoteRequestSchema = component(
  'OptionalNoteRequest',
  z.strictObject({ note: note.optional() }),
  'A command with an optional note.',
);
export const ReasonRequestSchema = component(
  'ReasonRequest',
  z.strictObject({ reason }),
  'A command that requires a reason.',
);
export const OptionalReasonRequestSchema = component(
  'OptionalReasonRequest',
  z.strictObject({ reason: reason.optional() }),
  'A command with an optional reason.',
);
export const HandoverCaseRequestSchema = component(
  'HandoverCaseRequest',
  z.strictObject({
    toTeam: TeamIdSchema,
    toStaffId: StaffIdSchema.optional(),
    reason,
  }),
  'Hand the case to another team (it must accept).',
);
export const EscalateCaseRequestSchema = component(
  'EscalateCaseRequest',
  z.strictObject({
    reason: EscalationReasonSchema,
    detail: z.string().min(1).max(2000),
    routeToTeam: TeamIdSchema.optional(),
  }),
  'Put the case in needs_human with a machine-readable reason (A-020).',
);
export const ConfirmFixRequestSchema = component(
  'ConfirmFixRequest',
  z.strictObject({
    problemId: ProblemIdSchema.optional().describe('Default: the primary problem.'),
    method: z.enum([
      'staff_verification',
      'provider_confirmation',
      'guest_confirmation',
      'human_override',
    ]),
    summary: z.string().min(1).max(2000),
    evidenceIds: z.array(EvidenceIdSchema).max(20).optional(),
    attachmentIds: z.array(AttachmentIdSchema).max(10).optional(),
  }),
  'Staff confirms a fix; the problem-type verifier decides (human_override is audited as such).',
);
export const VerificationResultSchema = component(
  'VerificationResult',
  z.object({
    case: CaseSchema,
    resolution: ResolutionSchema,
    eventIds: z.array(EventIdSchema),
  }),
  'Verifier outcome. verdict resolved moves the case verifying → resolved.',
);
export const CompleteSubticketRequestSchema = component(
  'CompleteSubticketRequest',
  z.strictObject({ outcome: z.string().min(1).max(2000) }),
  'Mark a subticket done with its outcome.',
);
export const CancelCaseRequestSchema = component(
  'CancelCaseRequest',
  z.strictObject({
    reason: CancellationReasonSchema,
    duplicateOfCaseId: CaseIdSchema.optional().describe('Required when reason = duplicate.'),
    note: note.optional(),
  }),
  'Cancel a case (final).',
);
export const AddCaseNoteRequestSchema = component(
  'AddCaseNoteRequest',
  z.strictObject({ text: z.string().min(1).max(4000) }),
  'Internal note.',
);
export const SetAgentModeRequestSchema = component(
  'SetAgentModeRequest',
  z.strictObject({ mode: AgentModeSchema, reason: reason.optional() }),
  'Pause/resume the agent on this case or switch it to assist-only (take-over, S-010).',
);

export const LinkExplanationInputSchema = component(
  'LinkExplanationInput',
  z.strictObject({
    reasonCode: LinkReasonCodeSchema,
    summary: z.string().min(1).max(1000),
    evidenceIds: z.array(EvidenceIdSchema).max(20).optional(),
  }),
  'Why you link/unlink (the server records who and when).',
);
export const LinkProblemRequestSchema = component(
  'LinkProblemRequest',
  z.strictObject({ problemId: ProblemIdSchema, explanation: LinkExplanationInputSchema }),
  'Move an existing problem into this case.',
);
export const UnlinkProblemRequestSchema = component(
  'UnlinkProblemRequest',
  z.strictObject({
    explanation: LinkExplanationInputSchema,
    destination: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('new_case') }),
      z.strictObject({ kind: z.literal('case'), caseId: CaseIdSchema }),
    ]),
  }),
  'Split a problem out of this case into a new or another case (a problem always has a case).',
);
export const ProblemMoveResultSchema = component(
  'ProblemMoveResult',
  z.object({
    problem: ProblemSchema,
    fromCase: CaseSchema,
    toCase: CaseSchema,
    eventIds: z.array(EventIdSchema),
  }),
  'Both cases after a problem moved.',
);
export const MarkDuplicateProblemRequestSchema = component(
  'MarkDuplicateProblemRequest',
  z.strictObject({
    duplicateOfProblemId: ProblemIdSchema,
    explanation: LinkExplanationInputSchema,
  }),
  'This problem is the same instance as another one.',
);

export const OpenIncidentRequestSchema = component(
  'OpenIncidentRequest',
  z.strictObject({
    title: z.string().min(1).max(200),
    scope: z.strictObject({
      propertyId: PropertyIdSchema.optional(),
      buildingId: BuildingIdSchema.optional(),
      unitIds: z.array(UnitIdSchema).max(500).optional(),
      deviceIds: z.array(DeviceIdSchema).max(100).optional(),
      system: IncidentSchema.shape.scope.shape.system.unwrap().optional(),
    }),
    cases: z
      .array(z.strictObject({ caseId: CaseIdSchema, explanation: LinkExplanationInputSchema }))
      .max(200)
      .optional(),
    ownerTeam: TeamIdSchema.optional(),
  }),
  'Open a shared-cause incident, optionally linking cases (each with an explanation).',
);
export const IncidentDetailSchema = component(
  'IncidentDetail',
  z.object({ incident: IncidentSchema, cases: z.array(OperationsRowSchema) }),
  'Incident plus its linked cases as table rows.',
);
export const LinkIncidentCaseRequestSchema = component(
  'LinkIncidentCaseRequest',
  z.strictObject({ caseId: CaseIdSchema, explanation: LinkExplanationInputSchema }),
  'Link a case to this incident.',
);
export const ExplanationRequestSchema = component(
  'ExplanationRequest',
  z.strictObject({ explanation: LinkExplanationInputSchema }),
  'A link change that only needs an explanation.',
);
export const UpdateIncidentStatusRequestSchema = component(
  'UpdateIncidentStatusRequest',
  z.strictObject({
    status: z.enum(['monitoring', 'resolved', 'cancelled']),
    note: note.optional(),
  }),
  'Move an incident on. Linked cases still verify individually.',
);

// ---------------------------------------------------------------------------------------------
// actions / approvals / tools
// ---------------------------------------------------------------------------------------------

export const ProposeActionRequestSchema = component(
  'ProposeActionRequest',
  z.strictObject({
    caseId: CaseIdSchema,
    problemId: ProblemIdSchema.optional(),
    toolId: ToolIdSchema,
    input: JsonObjectSchema,
    rationale: z.string().min(1).max(2000),
    evidenceIds: z.array(EvidenceIdSchema).max(20).optional(),
  }),
  'A staff member proposes a tool call. It goes through the same policy/approval/job path as the agent (S-011).',
);
export const ActionDetailSchema = component(
  'ActionDetail',
  z.object({
    action: ActionSchema,
    executions: z.array(ToolExecutionSchema),
    approval: ApprovalSchema.nullable(),
  }),
  'An action with every execution attempt and its approval.',
);
export const AssertExecutionRequestSchema = component(
  'AssertExecutionRequest',
  z.strictObject({
    kind: HumanAssertionSchema.shape.kind,
    statement: z.string().min(1).max(2000),
    providerRef: z.string().max(500).optional(),
    evidenceIds: z.array(EvidenceIdSchema).max(20).optional(),
    attachmentIds: z.array(AttachmentIdSchema).max(10).optional(),
  }),
  'Explicit human assertion that an action was performed (audited; replaces free-text "result").',
);

export const ApproveRequestSchema = component(
  'ApproveRequest',
  z.strictObject({ note: note.optional() }),
  'Approve as proposed.',
);
export const ModifyApprovalRequestSchema = component(
  'ModifyApprovalRequest',
  z.strictObject({ input: JsonObjectSchema, note }),
  'Approve with a modified tool input (re-validated and re-evaluated by policy).',
);
export const ApprovalDecisionResultSchema = component(
  'ApprovalDecisionResult',
  z.object({ approval: ApprovalSchema, action: ActionSchema, eventIds: z.array(EventIdSchema) }),
  'Approval and action after the decision.',
);
export const BatchApproveRequestSchema = component(
  'BatchApproveRequest',
  z.strictObject({ approvalIds: z.array(ApprovalIdSchema).min(1).max(50), note: note.optional() }),
  'Bulk approval: only homogeneous, low-risk approvals are accepted (S-014); others are refused per item.',
);
export const BatchApproveResultSchema = component(
  'BatchApproveResult',
  z.object({
    results: z.array(
      z.object({
        approvalId: ApprovalIdSchema,
        ok: z.boolean(),
        status: z.number().int(),
        errorType: z.string().nullable(),
        actionId: ActionIdSchema.nullable(),
      }),
    ),
  }),
  'Per-item outcome of a batch approval.',
);

// ---------------------------------------------------------------------------------------------
// agent / copilot / evidence / history / feedback / follow-ups
// ---------------------------------------------------------------------------------------------

export const StartAgentRunRequestSchema = component(
  'StartAgentRunRequest',
  z.strictObject({
    purpose: AgentRunPurposeSchema,
    instruction: z.string().min(1).max(4000).optional(),
  }),
  'Instruct the agent on a case (investigate, compare options, draft reply, retry vendor, ...).',
);
export const AgentRunAcceptedSchema = component(
  'AgentRunAccepted',
  z.object({ run: AgentRunSummarySchema, cursor: StreamCursorSchema }),
  'Run accepted; follow progress on /v1/agent-runs/{runId}/events.',
);
export const PostCopilotMessageRequestSchema = component(
  'PostCopilotMessageRequest',
  z.strictObject({
    clientMessageId: TurnIdSchema,
    text: z.string().min(1).max(4000),
  }),
  "A staff message to the case copilot (stored as a turn of the staff member's staff_copilot conversation).",
);
export const CopilotMessageAcceptedSchema = component(
  'CopilotMessageAccepted',
  z.object({
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema,
    runId: RunIdSchema,
    cursor: StreamCursorSchema,
  }),
  'Copilot message accepted; the answer streams on /v1/cases/{caseId}/copilot/events.',
);

export const CreateFeedbackRequestSchema = component(
  'CreateFeedbackRequest',
  z.strictObject({
    caseId: CaseIdSchema.optional(),
    runId: RunIdSchema.optional(),
    target: FeedbackTargetSchema,
    category: FeedbackCategorySchema,
    originalRecommendation: z.string().max(4000).optional(),
    correction: z.string().min(1).max(4000),
    rationale: z.string().min(1).max(4000),
  }),
  '"Correct Station" (S-012, D-015).',
);

export const ScheduleFollowupRequestSchema = component(
  'ScheduleFollowupRequest',
  z.strictObject({
    kind: FollowupSchema.shape.kind,
    dueAt: UtcTimestampSchema,
    description: z.string().min(1).max(1000),
  }),
  'Schedule a durable follow-up on a case.',
);

// ---------------------------------------------------------------------------------------------
// guest
// ---------------------------------------------------------------------------------------------

export const GuestReplyRequestSchema = component(
  'GuestReplyRequest',
  z.strictObject({
    kind: GuestReplyKindSchema,
    text: z.string().min(1).max(2000).optional(),
    language: LanguageTagSchema.optional(),
    attachmentIds: z.array(AttachmentIdSchema).max(10).optional(),
    observedAt: UtcTimestampSchema,
  }),
  "A structured guest reply about THIS case (path). Stored as a turn of the guest's web conversation.",
);
export const CreateGuestRequestRequestSchema = component(
  'CreateGuestRequestRequest',
  z.strictObject({
    kind: GuestRequestKindSchema,
    requestedDate: LocalDateSchema.optional(),
    requestedTime: LocalTimeSchema.optional(),
    nights: z.number().int().min(1).max(30).optional(),
    text: z.string().min(1).max(1000).optional(),
  }),
  'A stay request (late check-out, extension, ...). Prices are proposals until approved.',
);

// ---------------------------------------------------------------------------------------------
// intake (HMAC, server-to-server)
// ---------------------------------------------------------------------------------------------

export const IntakeAckSchema = component(
  'IntakeAck',
  z.object({
    accepted: z.literal(true),
    intakeId: IntakeIdSchema,
    duplicate: z.boolean().describe('true: this source event id was already accepted.'),
    receivedAt: UtcTimestampSchema,
    links: z.object({
      conversationId: ConversationIdSchema.nullable(),
      turnId: TurnIdSchema.nullable(),
      caseIds: z.array(CaseIdSchema),
    }),
  }),
  'Durable receipt of an intake signal. Correlation and planning run asynchronously.',
);

const intakeRefs = z
  .strictObject({
    caseId: CaseIdSchema.optional(),
    reservationId: ReservationIdSchema.optional(),
    unitId: UnitIdSchema.optional(),
    propertyId: PropertyIdSchema.optional(),
    deviceId: DeviceIdSchema.optional(),
    providerRef: z.string().max(500).optional(),
  })
  .describe('Hints for correlation; Station verifies them.');

export const ExternalEventIntakeSchema = component(
  'ExternalEventIntake',
  z.strictObject({
    schemaVersion: z.literal(2),
    eventId: z
      .string()
      .min(1)
      .max(200)
      .describe('Source idempotency key (also the Idempotency-Key).'),
    kind: z.enum([
      'technician_note',
      'email',
      'partner_update',
      'phone_call',
      'outside_world',
      'other',
    ]),
    occurredAt: UtcTimestampSchema,
    party: z
      .strictObject({
        kind: z.enum([
          'technician',
          'building_management',
          'cleaning_partner',
          'owner',
          'platform',
          'provider',
          'other',
        ]),
        name: z.string().min(1).max(200),
      })
      .optional(),
    refs: intakeRefs.optional(),
    text: z.string().min(1).max(4000),
    outcome: z
      .strictObject({
        status: z.enum(['fixed', 'not_fixed', 'needs_parts', 'visit_scheduled', 'unknown']),
        scheduledFor: UtcTimestampSchema.optional(),
      })
      .optional(),
  }),
  'Technician notes, partner updates, emails, phone notes (v2 of legacy /intake/external-event).',
);

export const DeviceEventIntakeSchema = component(
  'DeviceEventIntake',
  z.strictObject({
    schemaVersion: z.literal(1),
    eventId: z.string().min(1).max(200),
    deviceId: DeviceIdSchema,
    deviceKind: z.enum(['smart_lock', 'thermostat', 'sensor', 'meter', 'router', 'other']),
    kind: z.enum(['battery_low', 'offline', 'online', 'tamper', 'reading', 'alarm']),
    observedAt: UtcTimestampSchema,
    batteryLevel: z.number().min(0).max(100).optional(),
    reading: z
      .strictObject({
        metric: z.string().min(1).max(64),
        value: z.number(),
        unit: z.string().max(16),
      })
      .optional(),
    unitId: UnitIdSchema.optional(),
    propertyId: PropertyIdSchema.optional(),
  }),
  'IoT signal with device identity and freshness (I-008). Repeated alerts dedupe into one problem.',
);

export const PmsEventIntakeSchema = component(
  'PmsEventIntake',
  z.strictObject({
    schemaVersion: z.literal(1),
    eventId: z.string().min(1).max(200),
    kind: z.enum([
      'reservation_created',
      'reservation_modified',
      'reservation_cancelled',
      'checked_in',
      'checked_out',
      'unit_blocked',
      'unit_unblocked',
    ]),
    occurredAt: UtcTimestampSchema,
    reservationId: ReservationIdSchema.optional(),
    unitId: UnitIdSchema.optional(),
    payload: JsonObjectSchema.describe('Provider payload; validated by the PMS adapter.'),
  }),
  'PMS webhook (I-001).',
);

export const InboundMessageIntakeSchema = component(
  'InboundMessageIntake',
  z.strictObject({
    schemaVersion: z.literal(1),
    messageId: z.string().min(1).max(200).describe('Provider message id (idempotency).'),
    channel: z.enum(['sms', 'whatsapp', 'email', 'ota_message']),
    from: z.strictObject({
      address: z.string().min(1).max(320).describe('Phone/email/OTA handle. PII.'),
      displayName: z.string().max(200).optional(),
    }),
    threadRef: z.string().max(300).optional(),
    reservationHint: ReservationIdSchema.optional(),
    receivedAt: UtcTimestampSchema,
    text: z.strictObject({
      original: z.string().min(1).max(8000),
      language: LanguageTagSchema.optional(),
    }),
    hasAttachments: z.boolean().optional(),
  }),
  'Inbound guest message from a comms adapter; becomes a conversation turn (I-003).',
);

export const ProviderCallbackIntakeSchema = component(
  'ProviderCallbackIntake',
  z.strictObject({
    schemaVersion: z.literal(1),
    callbackId: z.string().min(1).max(200),
    adapterId: AdapterIdSchema,
    providerRef: z.string().min(1).max(500),
    status: z.enum(['accepted', 'in_progress', 'completed', 'failed', 'cancelled']),
    occurredAt: UtcTimestampSchema,
    detail: z.string().max(2000).optional(),
    payload: JsonObjectSchema.optional(),
  }),
  'Asynchronous provider outcome (work order done, message delivered, ...) → reconciles a ToolExecution.',
);

// ---------------------------------------------------------------------------------------------
// properties / reservations / audit / learning / demo
// ---------------------------------------------------------------------------------------------

export const PropertyDetailSchema = component(
  'PropertyDetail',
  z.object({
    property: PropertySchema,
    children: z.array(PropertySchema),
    units: z.array(UnitSchema),
    openIncidents: z.array(IncidentSchema),
    openCaseCount: z.number().int().min(0),
  }),
  'A property-hierarchy node with children, units and open incidents.',
);
export const PropertyOccupancySchema = component(
  'PropertyOccupancy',
  z.object({
    propertyId: PropertyIdSchema,
    from: LocalDateSchema,
    to: LocalDateSchema,
    units: z.array(
      z.object({
        unitId: UnitIdSchema,
        name: z.string().max(200),
        days: z.array(
          z.object({
            date: LocalDateSchema,
            status: z.enum(['occupied', 'arriving', 'departing', 'turnover', 'free', 'blocked']),
            reservationId: ReservationIdSchema.nullable(),
          }),
        ),
      }),
    ),
  }),
  'Day-by-day occupancy per unit (building view).',
);
export const UnitDetailSchema = component(
  'UnitDetail',
  z.object({
    unit: UnitSchema,
    currentReservation: ReservationSchema.nullable(),
    upcomingReservations: z.array(ReservationSchema),
    equipment: z.array(
      z.object({
        ref: z.string().max(100),
        name: z.string().max(200),
        status: z.enum([
          'operational',
          'out_of_order',
          'maintenance',
          'not_available',
          'to_be_replaced',
        ]),
      }),
    ),
  }),
  'Unit with current/upcoming stays and equipment status.',
);
export const ReservationDetailSchema = component(
  'ReservationDetail',
  z.object({
    reservation: ReservationSchema,
    unit: UnitSchema.nullable(),
    property: PropertySchema.nullable(),
    cases: z.array(OperationsRowSchema),
  }),
  'A reservation with its unit/property and cases (staff).',
);

export const AuditChainVerificationSchema = component(
  'AuditChainVerification',
  z.object({
    valid: z.boolean(),
    checkedEvents: z.number().int().min(0),
    headPosition: z.number().int().min(0),
    headHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    firstBrokenPosition: z.number().int().min(0).nullable(),
  }),
  'Result of verifying the hash-chained event log.',
);

export const LearningSuggestionSchema = component(
  'LearningSuggestion',
  z.object({
    id: LearningSuggestionIdSchema,
    kind: z.enum(['rule_change', 'autonomy_promotion', 'knowledge_update']),
    status: z.enum(['open', 'approved', 'rejected', 'dismissed']),
    summary: z.string().max(1000),
    rationale: z.string().max(4000),
    supportingCaseIds: z.array(CaseIdSchema),
    proposedChange: JsonObjectSchema,
    evalImpact: JsonObjectSchema.nullable().describe('Offline eval / backtest result (P-009).'),
    createdAt: UtcTimestampSchema,
    decidedBy: StaffIdSchema.nullable(),
    decidedAt: UtcTimestampSchema.nullable(),
  }),
  'A learned suggestion. Approval creates a new, versioned, human-approved policy (A-023); nothing changes authority automatically.',
);

export const DemoStateSchema = component(
  'DemoState',
  z.object({
    enabled: z.literal(true),
    clock: z.object({ now: UtcTimestampSchema }),
    played: z.number().int().min(0),
    total: z.number().int().min(0),
    nextSituation: z
      .object({ id: z.string().max(100), title: z.string().max(200), at: UtcTimestampSchema })
      .nullable(),
  }),
  'Demo-mode state (simulated clock, scripted situations).',
);
export const AdvanceDemoRequestSchema = component(
  'AdvanceDemoRequest',
  z.strictObject({
    steps: z.number().int().min(1).max(20).optional(),
    until: UtcTimestampSchema.optional(),
  }),
  'Play the next situation(s) through the real intake path.',
);
