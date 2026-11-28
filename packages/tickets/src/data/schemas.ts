import { z } from 'zod';

/**
 * Zod schemas for the fields of Arbio's data pack that the case core actually uses.
 * Every object is "loose": unknown fields pass through untouched, so the pack can grow
 * without breaking us. The data folder is read-only; nothing here writes to it.
 */

const Iso = z.iso.datetime({ offset: true });
const LocalDate = z.iso.date();
const HourMinute = z.string().regex(/^\d{2}:\d{2}$/);
const resourceId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}-[0-9a-f]{12}$`));
const ObjectId = z.string().regex(/^[0-9a-f]{24}$/);

export const UnitIdSchema = resourceId('unt');
export const ReservationIdSchema = resourceId('rsv');
export const BuildingIdSchema = resourceId('bld');
export const PropertyIdSchema = resourceId('prp');
export const SmartLockIdSchema = resourceId('sml');

const LockRefSchema = z.looseObject({
  type: z.string().nullable(),
  provider: z.string().nullable(),
  smartLockResourceId: SmartLockIdSchema.nullable(),
  defaultCode: z.string().nullable().optional(),
  additionalInfo: z.string().nullable().optional(),
});

export const CheckInStepSchema = z.looseObject({
  resourceId: resourceId('cis'),
  order: z.number().int(),
  name: z.string(),
  accessPoint: z.string(),
  accessMethods: z.array(
    z.looseObject({
      resourceId: resourceId('acm'),
      type: z.string(),
      instructions: z.string().nullable(),
    }),
  ),
  lock: LockRefSchema.nullable(),
  additionalInfo: z.string().nullable(),
});
export type CheckInStep = z.infer<typeof CheckInStepSchema>;

export const PointOfContactSchema = z.looseObject({
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  type: z.string(),
});
export type PointOfContact = z.infer<typeof PointOfContactSchema>;

const OperationalInfoSchema = z.looseObject({
  notes: z.string().nullable(),
  faqs: z
    .array(z.looseObject({ title: z.string(), description: z.string() }))
    .nullable()
    .optional(),
  checkInHints: z.string().nullable().optional(),
});

const HouseRulesSchema = z.looseObject({
  checkOutTime: HourMinute.nullable().optional(),
  checkInTime: HourMinute.nullable().optional(),
});
export type HouseRules = z.infer<typeof HouseRulesSchema>;

export const EquipmentStatusSchema = z.enum([
  'operational',
  'out_of_order',
  'maintenance',
  'not_available',
  'to_be_replaced',
]);

export const EquipmentSchema = z.looseObject({
  resourceId: resourceId('ame'),
  type: z.string(),
  name: z.string(),
  status: EquipmentStatusSchema,
  statusNote: z.string().nullable(),
  location: z.string().nullable(),
});
export type Equipment = z.infer<typeof EquipmentSchema>;

export const UnitSchema = z.looseObject({
  resourceId: UnitIdSchema,
  layer: z.literal('unit'),
  pmsId: z.string(),
  parent: z.string(),
  idReference: z.string(),
  maxOccupancy: z.number().int(),
  bedrooms: z.number().int(),
  maxPetsAllowed: z.number().int(),
  profile: z.looseObject({
    name: z.string(),
    unitType: z.string(),
    locationInBuilding: z.string().nullable(),
    beds: z.array(z.looseObject({ name: z.string().nullable(), type: z.string() })),
    technical: z
      .looseObject({
        heating: z.string().nullable(),
        boiler: z.string().nullable(),
        water: z.string().nullable(),
        electrical: z.string().nullable(),
      })
      .nullable(),
    facilities: z
      .looseObject({
        storage: z.string().nullable(),
        laundry: z.string().nullable(),
        parking: z.string().nullable(),
      })
      .nullable(),
  }),
  pointOfContacts: z.array(PointOfContactSchema),
  operationalInfo: OperationalInfoSchema.nullable(),
  accessInfo: z.looseObject({ checkInSteps: z.array(CheckInStepSchema) }).nullable(),
  equipmentAndAmenities: z.array(EquipmentSchema),
  houseRules: HouseRulesSchema.nullable(),
});
export type UnitRecord = z.infer<typeof UnitSchema>;

/** City, property and building records share one file and one shape. */
export const PropertyLayerSchema = z.looseObject({
  resourceId: z.string().regex(/^(cty|prp|bld)-[0-9a-f]{12}$/),
  layer: z.enum(['city', 'property', 'building']),
  pmsId: z.string(),
  /** null for cities */
  parent: z.string().nullable(),
  idReference: z.string(),
  city: z.string().optional(),
  country: z.string().optional(),
  profile: z
    .looseObject({
      name: z.string().optional(),
      address: z
        .looseObject({ city: z.string().optional(), fullAddress: z.string().optional() })
        .nullable()
        .optional(),
    })
    .optional(),
  operationalInfo: OperationalInfoSchema.nullable().optional(),
  accessInfo: z
    .looseObject({ checkInSteps: z.array(CheckInStepSchema).optional() })
    .nullable()
    .optional(),
  houseRules: HouseRulesSchema.nullable().optional(),
  pointOfContacts: z.array(PointOfContactSchema).optional(),
});
export type PropertyLayerRecord = z.infer<typeof PropertyLayerSchema>;

export const LifecycleStateSchema = z.enum([
  'booked',
  'confirmed',
  'pre_checkin',
  'during_stay',
  'post_checkout',
  'completed',
  'cancelled',
  'expired',
  'no_show',
]);

export const PaymentStateSchema = z.enum([
  'pending',
  'awaiting_charge',
  'payment_invalid',
  'charge_failed',
  'partially_paid',
  'paid',
  'refunded',
  'partially_refunded',
]);

export const ReservationSchema = z.looseObject({
  resourceId: ReservationIdSchema,
  unitResourceId: UnitIdSchema,
  channelName: z.string(),
  listingName: z.string(),
  lifecycleState: LifecycleStateSchema,
  paymentState: PaymentStateSchema,
  reservationCreatedAt: Iso,
  arrivalDate: LocalDate,
  departureDate: LocalDate,
  checkInTime: HourMinute,
  checkOutTime: HourMinute,
  totalPrice: z.number(),
  totalPaid: z.number(),
  guest: z.looseObject({
    firstName: z.string(),
    lastName: z.string(),
    fullName: z.string(),
    preferredLanguage: z.string(),
    composition: z.looseObject({
      numberOfGuests: z.number().int(),
      adults: z.number().int(),
      children: z.number().int(),
      infants: z.number().int(),
      pets: z.number().int(),
    }),
  }),
  pricing: z.looseObject({
    accommodation: z.number(),
    nightlyRate: z.number(),
    currency: z.string(),
  }),
  operationalData: z
    .looseObject({ guestNotes: z.string().nullable(), invoiceTo: z.string().nullable() })
    .nullable(),
  cancelledAt: Iso.optional(),
});
export type ReservationRecord = z.infer<typeof ReservationSchema>;

export const MessageSchema = z.looseObject({
  id: z.string(),
  body: z.string(),
  isIncoming: z.boolean(),
  isAutomation: z.boolean(),
  date: Iso,
  sentBy: z.string().nullable(),
});

export const ConversationSchema = z.looseObject({
  id: z.string(),
  reservationResourceId: ReservationIdSchema,
  type: z.string(),
  recipientName: z.string(),
  messages: z.array(MessageSchema),
});
export type ConversationRecord = z.infer<typeof ConversationSchema>;

export const KnowledgeSchema = z.looseObject({
  resourceId: resourceId('kne'),
  status: z.string(),
  aiEligible: z.boolean(),
  latestRevision: z.looseObject({
    revision: z.number().int(),
    title: z.string(),
    tags: z.array(z.string()),
    bodyMarkdown: z.string(),
    createdAt: Iso,
    createdBy: z.string(),
  }),
  links: z.array(
    z.looseObject({ resourceType: z.string(), resourceId: z.string(), linkMode: z.string() }),
  ),
});
export type KnowledgeRecord = z.infer<typeof KnowledgeSchema>;

export const PersonSchema = z.looseObject({
  _id: ObjectId,
  type: z.enum(['Team', 'Employee', 'Technician', 'Cleaner', 'Owner', 'Tool', 'System']),
  name: z.string(),
  description: z.string().nullable().optional(),
  parent: z.string().nullable().optional(),
  attributes: z
    .looseObject({
      availability: z.string().optional(),
      languages: z.array(z.string()).optional(),
      city: z.string().optional(),
      company: z.string().optional(),
    })
    .nullable()
    .optional(),
  status: z.string().optional(),
});
export type PersonRecord = z.infer<typeof PersonSchema>;

export const JobSchema = z.looseObject({
  jobId: z.number().int(),
  listingExternalId: z.string(),
  unitResourceId: UnitIdSchema,
  reservationResourceId: ReservationIdSchema.nullable(),
  name: z.string(),
  department: z.enum(['housekeeping', 'maintenance']),
  status: z.enum(['not_started', 'finished']),
  statusName: z.string(),
  scheduledDate: LocalDate.nullable(),
  scheduledTime: HourMinute.nullable(),
  finishedAt: Iso.nullable(),
  assignees: z.array(z.string()),
  notes: z.string().nullable(),
});
export type JobRecord = z.infer<typeof JobSchema>;

export const SmartLockDeviceSchema = z.looseObject({
  resourceId: SmartLockIdSchema,
  provider: z.enum(['vendor_a', 'vendor_b']),
  externalId: z.string(),
  name: z.string(),
  type: z.string(),
  deviceKind: z.string(),
  status: z.string(),
  batteryLevel: z.number().nullable(),
  lockState: z.string().nullable(),
  lastSeenAt: Iso,
});
export type SmartLockDevice = z.infer<typeof SmartLockDeviceSchema>;

export const AccessCodeSchema = z.looseObject({
  resourceId: resourceId('slc'),
  smartLockResourceId: SmartLockIdSchema,
  reservationResourceId: ReservationIdSchema,
  code: z.string(),
  validFrom: Iso,
  validUntil: Iso,
  status: z.string(),
});
export type AccessCode = z.infer<typeof AccessCodeSchema>;

export const SmartLocksFileSchema = z.looseObject({
  devices: z.array(SmartLockDeviceSchema),
  accessCodes: z.array(AccessCodeSchema),
});

export const EmailSchema = z.looseObject({
  id: z.string(),
  receivedAt: Iso,
  from: z.looseObject({ name: z.string(), email: z.string() }),
  to: z.array(z.string()),
  subject: z.string(),
  body: z.string(),
  mailbox: z.string(),
});
export type EmailRecord = z.infer<typeof EmailSchema>;

export const SituationEventKindSchema = z.enum([
  'guest_message',
  'phone_call',
  'email',
  'technician_note',
  'device_event',
  'cleaning',
  'checkout',
  'partner_update',
  'new_booking',
  'automation',
  'outside_world',
  'review',
  'arrival',
]);
export type SituationEventKind = z.infer<typeof SituationEventKindSchema>;

export const SituationSchema = z.looseObject({
  id: z.string().regex(/^S\d{2}$/),
  title: z.string(),
  whatIsGoingOn: z.string(),
  refs: z.looseObject({
    unitResourceIds: z.array(UnitIdSchema).optional(),
    reservationResourceIds: z.array(ReservationIdSchema).optional(),
  }),
  whatCanStillHappen: z.array(
    z.looseObject({
      at: Iso,
      kind: SituationEventKindSchema,
      by: z.string(),
      text: z.string(),
      refs: z.looseObject({
        reservationResourceId: ReservationIdSchema.optional(),
        smartLockResourceId: SmartLockIdSchema.optional(),
        unitResourceId: UnitIdSchema.optional(),
      }),
    }),
  ),
});
export type SituationRecord = z.infer<typeof SituationSchema>;

export const MetaSchema = z.looseObject({
  snapshotAt: Iso,
  timezone: z.literal('Europe/Berlin'),
  counts: z.record(z.string(), z.union([z.number(), z.record(z.string(), z.number())])),
});
export type MetaRecord = z.infer<typeof MetaSchema>;

/** The whole pack, validated. */
export interface ArbioPack {
  readonly meta: MetaRecord;
  readonly units: readonly UnitRecord[];
  readonly propertyLayers: readonly PropertyLayerRecord[];
  readonly reservations: readonly ReservationRecord[];
  readonly conversations: readonly ConversationRecord[];
  readonly knowledge: readonly KnowledgeRecord[];
  readonly people: readonly PersonRecord[];
  readonly jobs: readonly JobRecord[];
  readonly smartLocks: z.infer<typeof SmartLocksFileSchema>;
  readonly emails: readonly EmailRecord[];
  readonly situations: readonly SituationRecord[];
}

/** Which schema validates which file. */
export const PACK_FILES = {
  meta: { file: '_meta.json', schema: MetaSchema },
  units: { file: 'units.json', schema: z.array(UnitSchema) },
  propertyLayers: { file: 'properties.json', schema: z.array(PropertyLayerSchema) },
  reservations: { file: 'reservations.json', schema: z.array(ReservationSchema) },
  conversations: { file: 'conversations.json', schema: z.array(ConversationSchema) },
  knowledge: { file: 'knowledge.json', schema: z.array(KnowledgeSchema) },
  people: { file: 'people.json', schema: z.array(PersonSchema) },
  jobs: { file: 'cleaning_and_repairs.json', schema: z.array(JobSchema) },
  smartLocks: { file: 'smart_locks.json', schema: SmartLocksFileSchema },
  emails: { file: 'emails.json', schema: z.array(EmailSchema) },
  situations: { file: 'situations.json', schema: z.array(SituationSchema) },
} as const;
