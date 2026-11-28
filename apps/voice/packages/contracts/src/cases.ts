/**
 * Shared case / playbook / ticket contract.
 *
 * This is the hand-off point between the three workstreams:
 *  - Arbio Station (voice) produces a `GuestCase` from a conversation.
 *  - The playbook turns a case into a decision: solve with the guest, or propose actions.
 *  - The ticketing system owns `Ticket`s and the human approval of `ProposedAction`s.
 *
 * Arbio manages individual owners' apartments across many cities (not whole buildings), so
 * scope is reservation → unit → owner → city → supplier → portfolio. Arbio Station never runs the
 * apartment; it understands, helps, and prepares work for humans to approve.
 */
import { z } from 'zod';

const id = z.string().min(1).max(120);
const isoTime = z.string().datetime({ offset: true });
const shortText = z.string().min(1).max(500);
const longText = z.string().min(1).max(4_000);

export const caseChannelSchema = z.enum(['voice', 'chat', 'web-photo', 'phone-transcript', 'platform-message', 'staff']);
export const reporterSchema = z.enum(['guest', 'owner', 'neighbour', 'staff', 'cleaner']);

export const caseCategorySchema = z.enum([
  'access',           // door codes, keys, key box, lock-outs
  'heating-hot-water',
  'electricity',
  'water-leak',
  'appliance',
  'internet-tv',
  'cleanliness',      // arrival condition, supplies, linen
  'supplies',         // consumables: towels, coffee, toilet paper
  'noise-neighbours',
  'pests',
  'safety',           // smoke alarm, gas smell, injury
  'booking',          // late checkout, extension, early check-in, guest count
  'billing',
  'information',      // pure questions: wifi, transport, house rules
  'other'
]);
export type CaseCategory = z.infer<typeof caseCategorySchema>;

/** Smallest unit that the problem belongs to. A ticket can widen (e.g. unit → building → supplier). */
export const caseScopeSchema = z.enum(['reservation', 'unit', 'building', 'owner', 'city', 'supplier', 'portfolio']);
export type CaseScope = z.infer<typeof caseScopeSchema>;

/**
 * P0 safety or no access right now · P1 apartment not usable as booked · P2 real inconvenience ·
 * P3 cosmetic / information / can wait until the next turnover.
 */
export const urgencyLevelSchema = z.enum(['P0', 'P1', 'P2', 'P3']);
export type UrgencyLevel = z.infer<typeof urgencyLevelSchema>;

export const urgencyModifierSchema = z.enum([
  'night-time',
  'cold-season',
  'vulnerable-guest',      // infants, elderly, medical need (stated by the guest, never inferred)
  'guest-outside',         // cannot enter the apartment
  'stay-ending-soon',
  'long-stay-remaining',
  'next-check-in-soon',    // turnover deadline
  'repeat-issue',
  'property-damage-risk',
  'guest-distressed',
  'review-risk',
  'building-full-no-relocation' // whole building is 100% occupied; cannot relocate guest in-building -> escalate repair urgently
]);
export type UrgencyModifier = z.infer<typeof urgencyModifierSchema>;

export const urgencySchema = z.object({
  level: urgencyLevelSchema,
  baseLevel: urgencyLevelSchema,
  modifiers: z.array(urgencyModifierSchema).max(12),
  reason: shortText
}).strict();
export type Urgency = z.infer<typeof urgencySchema>;

export const resolvabilitySchema = z.enum([
  'info-only',        // answered, nothing to fix
  'self-serve',       // guest can fix with playbook steps
  'remote-staff',     // staff can fix remotely (reset code, approve checkout)
  'on-site',          // someone has to visit
  'external-vendor'   // plumber, locksmith, internet provider
]);

export const guestImpactSchema = z.enum(['none', 'inconvenience', 'partial-use', 'cannot-use', 'safety']);
export const sentimentSchema = z.enum(['calm', 'curious', 'frustrated', 'distressed', 'angry']);

/** A fact Arbio Station learned once and must never ask for again. Latest correction wins. */
export const caseFactSchema = z.object({
  key: z.string().min(1).max(60),          // e.g. room, onset, appliance, errorCode, guestCount
  value: shortText,
  source: z.enum(['guest-said', 'photo', 'reservation', 'house-guide', 'staff']),
  transcriptItemId: id.optional(),
  supersedes: z.string().max(60).optional()
}).strict();

export const casePhotoSchema = z.object({
  id,
  caption: shortText,
  /** What a vision model observed. Staff-facing; never presented to the guest as a diagnosis. */
  aiObservation: shortText.optional()
}).strict();

export const teamSchema = z.enum([
  'guest-support',
  'cleaning',
  'maintenance',
  'local-ops',
  'property-management',
  'guest-experience',
  'central-ops',
  'owner-relations',
  'finance',
  'finops',
  'building-management',
  'vendor'
]);
export type Team = z.infer<typeof teamSchema>;

/**
 * Actions Arbio Station may *propose*. `risk` decides who may trigger them:
 *  safe-auto     → may run automatically once the playbook allows it (e.g. send a guest update)
 *  needs-approval → one-button approval by a staff member in the ticket UI
 *  human-only    → staff decide and act themselves; Arbio Station only prepares context
 */
export const actionTypeSchema = z.enum([
  'message-guest',
  'notify-team',
  'schedule-cleaning',
  'dispatch-maintenance',
  'contact-vendor',
  'reset-access-code',
  'approve-late-checkout',
  'inform-owner',
  'refund-review',
  'call-guest',
  'relocate-guest',
  'block-calendar',
  'escalate-building-mgmt'
]);
export type ActionType = z.infer<typeof actionTypeSchema>;
export const actionRiskSchema = z.enum(['safe-auto', 'needs-approval', 'human-only']);
export type ActionRisk = z.infer<typeof actionRiskSchema>;
export const actionStatusSchema = z.enum(['proposed', 'approved', 'executed', 'rejected', 'expired']);
export type ActionStatus = z.infer<typeof actionStatusSchema>;

export const proposedActionSchema = z.object({
  id,
  type: actionTypeSchema,
  team: teamSchema,
  risk: actionRiskSchema,
  status: actionStatusSchema,
  /** One line on the approval button, e.g. "Send cleaner today 14:00–16:00". */
  label: shortText,
  /** Draft message or instruction, ready to send after approval. */
  draft: longText.optional(),
  approvedBy: z.string().max(120).optional(),
  decidedAt: isoTime.optional()
}).strict();
export type ProposedAction = z.infer<typeof proposedActionSchema>;

export const playbookMatchSchema = z.object({
  playbookId: id,
  version: z.string().min(1).max(40),
  confidence: z.number().min(0).max(1),
  /** Which guest step was reached before escalation, if any. */
  stepsTried: z.array(shortText).max(20),
  outcome: z.enum(['answered', 'solved-with-guest', 'escalated', 'no-match'])
}).strict();

export const guestCaseSchema = z.object({
  id,
  createdAt: isoTime,
  updatedAt: isoTime,
  channel: caseChannelSchema,
  reporter: reporterSchema,
  language: z.enum(['en', 'de', 'fr', 'it']),
  unitId: id,
  reservationId: id.optional(),
  ownerId: id.optional(),
  city: z.string().min(1).max(80),
  sessionId: id.optional(),
  /** One-paragraph summary for staff. Written once, updated on change, never re-asked. */
  summary: longText,
  category: caseCategorySchema,
  subcategory: z.string().max(80).optional(),
  scope: caseScopeSchema,
  urgency: urgencySchema,
  guestImpact: guestImpactSchema,
  sentiment: sentimentSchema,
  resolvability: resolvabilitySchema,
  facts: z.array(caseFactSchema).max(60),
  attemptedSteps: z.array(shortText).max(20),
  photos: z.array(casePhotoSchema).max(10),
  openQuestions: z.array(shortText).max(10),
  playbook: playbookMatchSchema.optional(),
  proposedActions: z.array(proposedActionSchema).max(10),
  status: z.enum(['open', 'answered', 'solved-by-guest', 'escalated', 'closed']),
  ticketIds: z.array(id).max(10)
}).strict();
export type GuestCase = z.infer<typeof guestCaseSchema>;

export const ticketStatusSchema = z.enum([
  'new',          // created, not looked at
  'triaged',      // urgency/team confirmed by a human or the playbook
  'assigned',     // someone owns it
  'in-progress',
  'waiting',      // see waitingOn
  'resolved',     // work done, guest not yet confirmed
  'closed'        // guest confirmed or auto-closed after the stay
]);
export type TicketStatus = z.infer<typeof ticketStatusSchema>;

export const ticketEventSchema = z.object({
  at: isoTime,
  actor: z.string().min(1).max(120), // 'arbio-station', 'system', 'staff:<id>', 'guest'
  kind: z.enum(['created', 'status', 'note', 'guest-update', 'action', 'linked', 'scope-changed', 'urgency-changed', 'case-updated']),
  text: longText,
  /** Guest-visible events are what the guest is told; everything else stays internal. */
  guestVisible: z.boolean()
}).strict();

export const ticketSchema = z.object({
  id,
  title: shortText,
  caseIds: z.array(id).min(1).max(20),
  unitId: id,
  reservationId: id.optional(),
  city: z.string().min(1).max(80),
  scope: caseScopeSchema,
  team: teamSchema,
  owner: z.string().max(120).optional(),
  status: ticketStatusSchema,
  waitingOn: z.enum(['guest', 'vendor', 'parts', 'owner', 'access', 'approval']).optional(),
  urgency: urgencySchema,
  dueBy: isoTime.optional(),
  /** Plain-language line the guest sees, e.g. "A technician is booked for today, 15:00–17:00." */
  guestStatus: shortText,
  proposedActions: z.array(proposedActionSchema).max(10),
  linkedTicketIds: z.array(id).max(20),
  timeline: z.array(ticketEventSchema).min(1).max(500)
}).strict();
export type Ticket = z.infer<typeof ticketSchema>;

/**
 * Organisational knowledge: what to do for a kind of problem. Starts from mentor interviews
 * and house manuals; resolved tickets propose new versions that a human approves.
 */
export const playbookEntrySchema = z.object({
  id,
  version: z.string().min(1).max(40),
  title: shortText,
  category: caseCategorySchema,
  appliesTo: z.object({
    scope: caseScopeSchema,
    unitIds: z.array(id).max(500).optional(),
    cities: z.array(z.string().max(80)).max(50).optional()
  }).strict(),
  /** Phrases / signals that point to this playbook. */
  signals: z.array(shortText).min(1).max(30),
  defaultUrgency: urgencyLevelSchema,
  raiseUrgencyWhen: z.array(z.object({ modifier: urgencyModifierSchema, to: urgencyLevelSchema }).strict()).max(12),
  /** Steps Arbio Station may walk the guest through, in order. Empty = never self-serve. */
  guestSteps: z.array(shortText).max(15),
  escalateWhen: z.array(shortText).min(1).max(15),
  team: teamSchema,
  actions: z.array(z.object({ type: actionTypeSchema, risk: actionRiskSchema, label: shortText }).strict()).max(10),
  guestMessages: z.object({
    onEscalate: shortText,
    onAssigned: shortText,
    onResolved: shortText
  }).strict(),
  source: z.enum(['mentor-interview', 'house-manual', 'resolved-ticket', 'draft']),
  approved: z.boolean()
}).strict();
export type PlaybookEntry = z.infer<typeof playbookEntrySchema>;

/** One worked example: the conversation, and what every layer should produce from it. */
export const caseScenarioSchema = z.object({
  id,
  title: shortText,
  teaches: shortText,
  synthetic: z.literal(true),
  context: z.object({
    unitId: id,
    city: z.string().max(80),
    reservationId: id.optional(),
    localTime: isoTime,
    stay: shortText,
    nextCheckIn: isoTime.optional()
  }).strict(),
  conversation: z.array(z.object({
    speaker: z.enum(['guest', 'arbio-station', 'staff', 'neighbour']),
    text: longText,
    photoId: id.optional()
  }).strict()).min(1).max(60),
  expectedCase: guestCaseSchema,
  expectedTicket: ticketSchema.optional(),
  /** What happens later, and how the ticket should change by itself. */
  laterEvents: z.array(z.object({
    at: isoTime,
    event: shortText,
    expectedChange: shortText
  }).strict()).max(10)
}).strict();
export type CaseScenario = z.infer<typeof caseScenarioSchema>;

export const caseScenarioFileSchema = z.object({
  version: z.literal(1),
  label: shortText,
  playbooks: z.array(playbookEntrySchema).min(1).max(200),
  scenarios: z.array(caseScenarioSchema).min(1).max(200)
}).strict();
export type CaseScenarioFile = z.infer<typeof caseScenarioFileSchema>;

// ---- Voice-to-Ticket Agentic Extensions (Parent Ticket + Baby Tickets + Building Occupancy) ----

export const buildingOccupancySchema = z.object({
  buildingId: id,
  propertyId: id.optional(),
  buildingName: shortText.optional(),
  city: z.string().min(1).max(80),
  totalUnits: z.number().int().nonnegative(),
  occupiedUnits: z.number().int().nonnegative(),
  freeSameBuildingUnits: z.array(id).max(100),
  freeSameCityUnits: z.array(id).max(200),
  occupancyRate: z.number().min(0).max(1),
  /** True when zero compatible spare rooms exist in the same building -> escalates repair urgency. */
  buildingFullNoRelocation: z.boolean(),
  evaluatedAt: isoTime,
  windowFrom: z.string().min(1).max(40),
  windowTo: z.string().min(1).max(40),
  reason: shortText
}).strict();
export type BuildingOccupancy = z.infer<typeof buildingOccupancySchema>;

export const conflictWarningSchema = z.object({
  id,
  topic: z.string().min(1).max(80),
  field: z.string().min(1).max(120),
  winnerSource: shortText,
  winnerValue: shortText,
  supersededSource: shortText,
  supersededValue: shortText,
  severity: z.enum(['info', 'warning', 'critical']),
  summary: longText
}).strict();
export type ConflictWarning = z.infer<typeof conflictWarningSchema>;

export const triageProvenanceSchema = z.object({
  engine: z.string().min(1).max(80),
  model: z.string().max(120).optional(),
  /** True ONLY when produced by a real remote/local model call; false for deterministic fallback. */
  live: z.boolean(),
  latencyMs: z.number().nonnegative().optional(),
  note: shortText.optional()
}).strict();
export type TriageProvenance = z.infer<typeof triageProvenanceSchema>;

export const subTicketStatusSchema = z.enum([
  'open',
  'blocked',
  'assigned',
  'in-progress',
  'waiting',
  'resolved',
  'cancelled'
]);
export type SubTicketStatus = z.infer<typeof subTicketStatusSchema>;

/** Per-team "Baby Ticket" draft generated by Triage before persistence. */
export const subTicketDraftSchema = z.object({
  key: z.string().min(1).max(60),
  team: teamSchema,
  title: shortText,
  summary: longText,
  suggestedOwner: z.string().max(120).optional(),
  ownerShiftStatus: z.enum(['on-duty', 'on-call', 'off-shift', 'unknown']).optional(),
  urgency: urgencyLevelSchema,
  blockedByKeys: z.array(z.string().min(1).max(60)).max(10).default([]),
  requiredBeforeExecution: z.boolean().default(false),
  proposedActions: z.array(proposedActionSchema).max(10).default([]),
  evidenceRefs: z.array(shortText).max(20).default([])
}).strict();
export type SubTicketDraft = z.infer<typeof subTicketDraftSchema>;

/** Persisted per-team "Baby Ticket" owned by a specialist team under a Parent Ticket. */
export const subTicketSchema = z.object({
  id,
  parentTicketId: id,
  key: z.string().min(1).max(60),
  team: teamSchema,
  title: shortText,
  summary: longText,
  owner: z.string().max(120).optional(),
  ownerShiftStatus: z.enum(['on-duty', 'on-call', 'off-shift', 'unknown']).optional(),
  status: subTicketStatusSchema,
  urgency: urgencyLevelSchema,
  blockedByIds: z.array(id).max(10),
  waitingOn: z.enum(['guest', 'vendor', 'parts', 'owner', 'access', 'approval']).optional(),
  dueBy: isoTime.optional(),
  proposedActions: z.array(proposedActionSchema).max(10),
  evidenceRefs: z.array(shortText).max(20),
  notes: z.array(shortText).max(50),
  createdAt: isoTime,
  updatedAt: isoTime
}).strict();
export type SubTicket = z.infer<typeof subTicketSchema>;

/**
 * Full Parent Ticket owned by Guest Communication (guest lifecycle) with per-team Baby Tickets,
 * building occupancy snapshot, contradiction warnings, and human-in-the-loop approval state.
 */
export const parentTicketSchema = ticketSchema.extend({
  subTickets: z.array(subTicketSchema).max(20),
  buildingOccupancy: buildingOccupancySchema.optional(),
  conflictWarnings: z.array(conflictWarningSchema).max(20),
  needsHumanTriage: z.boolean(),
  triageProvenance: triageProvenanceSchema.optional(),
  situationId: z.string().max(40).optional(),
  replayedEventCount: z.number().int().nonnegative().optional(),
  createdAt: isoTime,
  updatedAt: isoTime
}).strict();
export type ParentTicket = z.infer<typeof parentTicketSchema>;

/** Idempotent intake payload from Triage/Voice into the Ticketing Core (in-process or HTTP). */
export const caseIntakePayloadSchema = z.object({
  idempotencyKey: id,
  case: guestCaseSchema,
  subTicketDrafts: z.array(subTicketDraftSchema).max(12),
  buildingOccupancy: buildingOccupancySchema.optional(),
  conflictWarnings: z.array(conflictWarningSchema).max(20).default([]),
  needsHumanTriage: z.boolean().default(false),
  triageProvenance: triageProvenanceSchema.optional(),
  transcriptExcerpt: longText.optional(),
  sourceSummary: longText.optional(),
  situationId: z.string().max(40).optional()
}).strict();
export type CaseIntakePayload = z.infer<typeof caseIntakePayloadSchema>;

/** Live editable guest-facing summary card ("Here's what I've got") during a voice session. */
export const caseDraftSnapshotSchema = z.object({
  sessionId: id,
  unitId: id,
  reservationId: id.optional(),
  category: caseCategorySchema.optional(),
  summary: z.string().max(4_000),
  facts: z.array(caseFactSchema).max(60),
  attemptedSteps: z.array(shortText).max(20),
  photos: z.array(casePhotoSchema).max(10),
  openQuestions: z.array(shortText).max(10),
  urgency: urgencySchema.optional(),
  buildingOccupancy: buildingOccupancySchema.optional(),
  conflictWarnings: z.array(conflictWarningSchema).max(20),
  status: z.enum(['collecting', 'ready-for-review', 'submitted']),
  submittedCaseId: id.optional(),
  submittedTicketId: id.optional(),
  updatedAt: isoTime
}).strict();
export type CaseDraftSnapshot = z.infer<typeof caseDraftSnapshotSchema>;

/** Strictly guest-safe projection of a Parent Ticket (only guestVisible === true events). */
export const guestTicketStatusViewSchema = z.object({
  ticketId: id,
  title: shortText,
  status: ticketStatusSchema,
  urgencyLevel: urgencyLevelSchema,
  guestStatus: shortText,
  updatedAt: isoTime,
  dueBy: isoTime.optional(),
  visibleEvents: z.array(ticketEventSchema).max(50)
}).strict();
export type GuestTicketStatusView = z.infer<typeof guestTicketStatusViewSchema>;

/** Human-gated Knowledge Base write-back proposal generated from a resolved ticket. */
export const kbUpdateDraftSchema = z.object({
  id,
  ticketId: id,
  unitId: id,
  scope: caseScopeSchema,
  title: shortText,
  proposedContent: longText,
  targetLayer: z.enum(['unit', 'building', 'property', 'city']),
  rationale: shortText,
  qualityGate: z.object({
    passed: z.boolean(),
    piiClean: z.boolean(),
    contradictionFree: z.boolean(),
    confidence: z.number().min(0).max(1),
    engine: z.string().min(1).max(80),
    notes: z.array(shortText).max(10)
  }).strict(),
  status: z.enum(['pending-approval', 'approved', 'rejected']),
  approvedBy: z.string().max(120).optional(),
  decidedAt: isoTime.optional(),
  createdAt: isoTime
}).strict();
export type KbUpdateDraft = z.infer<typeof kbUpdateDraftSchema>;

/** Proactive anomaly detected from arbio_data before a guest calls. */
export const proactiveSignalSchema = z.object({
  id,
  kind: z.enum([
    'low-battery',
    'unread-email',
    'double-booking',
    'out-of-order-appliance',
    'turnover-conflict',
    'noise-warning'
  ]),
  severity: urgencyLevelSchema,
  unitId: id,
  buildingId: id.optional(),
  propertyId: id.optional(),
  reservationId: id.optional(),
  title: shortText,
  summary: longText,
  evidenceIds: z.array(shortText).max(20),
  suggestedTeam: teamSchema,
  situationId: z.string().max(40).optional(),
  detectedAt: isoTime
}).strict();
export type ProactiveSignal = z.infer<typeof proactiveSignalSchema>;

// ---- Live AI Execution Trace (n8n-style step-by-step observability, staff/operator ONLY) ----

export const executionTraceStageSchema = z.enum([
  'speech',
  'voice-tool',
  'supervisor',
  'context-enrich',
  'system-one',
  'policy-firewall',
  'ticket-intake',
  'human-action'
]);
export type ExecutionTraceStage = z.infer<typeof executionTraceStageSchema>;

export const executionTraceStatusSchema = z.enum(['running', 'ok', 'warning', 'blocked', 'error']);
export type ExecutionTraceStatus = z.infer<typeof executionTraceStatusSchema>;

export const executionTraceStepSchema = z.object({
  id,
  sessionId: id,
  parentStepId: id.optional(),
  stage: executionTraceStageSchema,
  nodeName: shortText,
  status: executionTraceStatusSchema,
  startedAt: isoTime,
  completedAt: isoTime.optional(),
  durationMs: z.number().nonnegative().optional(),
  summary: shortText,
  provider: z.string().max(120).optional(),
  model: z.string().max(120).optional(),
  live: z.boolean().optional(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  metadata: z.record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean()])).optional()
}).strict();
export type ExecutionTraceStep = z.infer<typeof executionTraceStepSchema>;
