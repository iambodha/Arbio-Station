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

/** Smallest unit that the problem belongs to. A ticket can widen (e.g. unit → supplier). */
export const caseScopeSchema = z.enum(['reservation', 'unit', 'owner', 'city', 'supplier', 'portfolio']);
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
  'review-risk'
]);

export const urgencySchema = z.object({
  level: urgencyLevelSchema,
  baseLevel: urgencyLevelSchema,
  modifiers: z.array(urgencyModifierSchema).max(11),
  reason: shortText
}).strict();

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

export const teamSchema = z.enum(['guest-support', 'cleaning', 'maintenance', 'local-ops', 'owner-relations', 'finance', 'vendor']);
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
  'call-guest'
]);
export const actionRiskSchema = z.enum(['safe-auto', 'needs-approval', 'human-only']);
export const actionStatusSchema = z.enum(['proposed', 'approved', 'executed', 'rejected', 'expired']);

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
  language: z.enum(['en', 'de', 'fr']),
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
  raiseUrgencyWhen: z.array(z.object({ modifier: urgencyModifierSchema, to: urgencyLevelSchema }).strict()).max(11),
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
