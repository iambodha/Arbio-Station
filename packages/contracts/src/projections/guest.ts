import { z } from 'zod';
import {
  CaseIdSchema,
  GuestRequestIdSchema,
  NotificationIdSchema,
  ReservationIdSchema,
  SourceIdSchema,
} from '../ids.js';
import {
  LanguageTagSchema,
  LocalDateSchema,
  LocalTimeSchema,
  MoneySchema,
  TimeZoneSchema,
  UtcTimestampSchema,
} from '../primitives.js';
import { component } from '../registry.js';

/**
 * Guest-safe projections (G-005). Built server-side from templates and guest-visible sources
 * only: no internal notes, reasoning, vendor details, staff names, other reservations or
 * access codes (codes only via GuestBackupCodeRelease). Free text from staff/agents never
 * appears here unless it went through the guest-message templates/disclosure guard.
 */

export const StayStageSchema = component(
  'StayStage',
  z.enum(['pre_arrival', 'arrival_day', 'in_stay', 'departure_day', 'post_stay']),
  'Where the guest is in their stay.',
);

export const GuestStaySchema = component(
  'GuestStay',
  z.object({
    reservationId: ReservationIdSchema,
    guestFirstName: z.string().max(100).nullable(),
    language: LanguageTagSchema,
    stage: StayStageSchema,
    property: z.object({
      name: z.string().max(200),
      addressLine: z.string().max(300).nullable(),
      city: z.string().max(100).nullable(),
    }),
    unit: z.object({ name: z.string().max(200), floorInfo: z.string().max(200).nullable() }),
    timeZone: TimeZoneSchema,
    checkIn: z.object({ date: LocalDateSchema, time: LocalTimeSchema, at: UtcTimestampSchema }),
    checkOut: z.object({ date: LocalDateSchema, time: LocalTimeSchema, at: UtcTimestampSchema }),
    checkInSteps: z.array(
      z.object({
        order: z.number().int().min(1),
        title: z.string().max(200),
        instructions: z.string().max(2000).describe('Never contains a code.'),
      }),
    ),
    access: z.object({
      method: z.enum(['smart_lock', 'key_box', 'reception', 'host', 'other']),
      codeDelivery: z
        .enum(['before_arrival_message', 'backup_code_reveal', 'not_applicable'])
        .describe('How the guest gets their code; the code itself is never in this projection.'),
      backupCodeAvailable: z.boolean(),
    }),
    wifi: z
      .object({ networkName: z.string().max(100), password: z.string().max(100) })
      .nullable()
      .describe('Only from the check-in day until check-out.'),
    houseRules: z.array(z.object({ title: z.string().max(200), text: z.string().max(2000) })),
    guide: z.array(
      z.object({
        sourceId: SourceIdSchema,
        title: z.string().max(200),
        summary: z.string().max(1000),
      }),
    ),
    support: z.object({
      emergencyPhone: z.string().max(40).nullable(),
      channels: z.array(z.enum(['voice', 'web_chat', 'whatsapp', 'sms', 'email', 'phone'])),
    }),
  }),
  'Guest-safe view of one stay (replaces bundling the data pack into the browser, G-004).',
);
export type GuestStay = z.infer<typeof GuestStaySchema>;

export const GuestFacingStatusSchema = component(
  'GuestFacingStatus',
  z.enum([
    'received',
    'working_on_it',
    'waiting_for_partner',
    'waiting_for_you',
    'fixed_please_confirm',
    'resolved',
    'closed',
  ]),
  'Case status in guest words (derived from CaseState + waitingOn; same values as the legacy guest view).',
);
export type GuestFacingStatus = z.infer<typeof GuestFacingStatusSchema>;

export const GuestReplyKindSchema = component(
  'GuestReplyKind',
  z.enum([
    'confirm_fixed',
    'still_broken',
    'add_info',
    'confirm_move',
    'decline_move',
    'request_human',
  ]),
  'Structured replies the guest may give on a case.',
);

export const GuestCaseSchema = component(
  'GuestCase',
  z.object({
    caseId: CaseIdSchema,
    topic: z.string().max(200).describe('Template-rendered topic, e.g. "Heating".'),
    status: GuestFacingStatusSchema,
    headline: z.string().max(300),
    nextStep: z.string().max(500),
    timeWindow: z.object({ until: UtcTimestampSchema, text: z.string().max(200) }).nullable(),
    needsGuestAction: z.boolean(),
    allowedReplies: z.array(GuestReplyKindSchema),
    openedAt: UtcTimestampSchema,
    updatedAt: UtcTimestampSchema,
  }),
  'One case as the guest sees it.',
);
export type GuestCase = z.infer<typeof GuestCaseSchema>;

export const GuestCaseDetailSchema = component(
  'GuestCaseDetail',
  z.object({
    case: GuestCaseSchema,
    stages: z.array(
      z.object({
        key: z.enum(['received', 'diagnosing', 'fixing', 'checking', 'done']),
        state: z.enum(['done', 'current', 'upcoming']),
        label: z.string().max(100),
        at: UtcTimestampSchema.nullable(),
      }),
    ),
    timeline: z.array(
      z.object({
        at: UtcTimestampSchema,
        kind: z.enum(['you_wrote', 'we_wrote', 'status', 'appointment']),
        text: z.string().max(2000),
      }),
    ),
    tips: z.array(z.string().max(500)),
  }),
  'Guest case detail: stages and a guest-safe timeline across voice/web/messaging (G-006).',
);
export type GuestCaseDetail = z.infer<typeof GuestCaseDetailSchema>;

export const GuestRequestKindSchema = component(
  'GuestRequestKind',
  z.enum([
    'late_checkout',
    'early_checkin',
    'extend_stay',
    'extra_cleaning',
    'item_request',
    'parking',
    'other',
  ]),
  'What a guest can request for their stay.',
);

export const GuestRequestSchema = component(
  'GuestRequest',
  z.object({
    id: GuestRequestIdSchema,
    kind: GuestRequestKindSchema,
    status: z.enum(['submitted', 'reviewing', 'approved', 'declined', 'cancelled']),
    details: z.object({
      requestedDate: LocalDateSchema.nullable(),
      requestedTime: LocalTimeSchema.nullable(),
      nights: z.number().int().min(1).max(30).nullable(),
      text: z.string().max(1000).nullable(),
    }),
    quote: MoneySchema.nullable().describe('Proposed price; only binding once status = approved.'),
    caseId: CaseIdSchema.nullable(),
    submittedAt: UtcTimestampSchema,
    decidedAt: UtcTimestampSchema.nullable(),
  }),
  'A stay request and its authoritative status.',
);
export type GuestRequest = z.infer<typeof GuestRequestSchema>;

export const GuestNotificationSchema = component(
  'GuestNotification',
  z.object({
    id: NotificationIdSchema,
    kind: z.enum(['case_update', 'request_update', 'stay_info', 'safety']),
    title: z.string().max(200),
    body: z.string().max(2000),
    caseId: CaseIdSchema.nullable(),
    createdAt: UtcTimestampSchema,
    readAt: UtcTimestampSchema.nullable(),
  }),
  'In-app notification for the guest (event-driven, G-008).',
);
export type GuestNotification = z.infer<typeof GuestNotificationSchema>;

export const GuestBackupCodeReleaseSchema = component(
  'GuestBackupCodeRelease',
  z.object({
    codes: z.array(
      z.object({
        kind: z.enum(['door_code', 'key_box_code']),
        label: z.string().max(200),
        code: z.string().min(1).max(32),
        validFrom: UtcTimestampSchema.nullable(),
        validUntil: UtcTimestampSchema.nullable(),
      }),
    ),
    releasedAt: UtcTimestampSchema,
  }),
  'The ONLY response that carries an access code (SEC-005). Never cached, logged or stored in history.',
);
export type GuestBackupCodeRelease = z.infer<typeof GuestBackupCodeReleaseSchema>;

/** A card the assistant shows/speaks (source link, case status, place). */
export const GuestCardSchema = component(
  'GuestCard',
  z.object({
    kind: z.enum(['case_status', 'source', 'link', 'place']),
    title: z.string().max(200),
    body: z.string().max(1000).nullable(),
    url: z
      .string()
      .regex(/^https:\/\/[^\s]+$/)
      .max(2000)
      .nullable(),
    sourceId: SourceIdSchema.nullable(),
    caseId: CaseIdSchema.nullable(),
  }),
  'Guest-safe presentation card.',
);
export type GuestCard = z.infer<typeof GuestCardSchema>;
