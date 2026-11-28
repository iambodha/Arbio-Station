import { type SQL, sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

/**
 * Evidence-layer schema (W1: D-001..D-016, SEC-001, SEC-004, SEC-005). Self-contained like
 * schema.ts (drizzle-kit loads it on its own). The event store in schema.ts is untouched.
 *
 * Rules every table here follows:
 * - Multi-tenant (SEC-001): `tenant_id` on every row, primary keys are `(tenant_id, id)` and
 *   every concrete single-id reference has a composite `(tenant_id, <ref>)` foreign key (0004,
 *   0006), so such a column can never point into another tenant. Polymorphic node references
 *   (`access_secrets.node_id`, `property_contacts.node_id`) are checked by a trigger and the
 *   `units.wifi_secret_id` cycle by a deferred foreign key (0007). Id ARRAYS (`unit_ids`,
 *   `anchor_ids`, `node_ids`) and polymorphic `knowledge_links.resource_id` /
 *   `evidence_links.target_id` are not database-enforced; their writers derive them from
 *   tenant-scoped reads.
 * - `created_at` and `source_lineage` (where the row came from, D-001/D-016) on every row.
 * - No plaintext access secret anywhere (SEC-005). Door/keybox/locker codes, smart-lock PINs and
 *   wifi passwords live only in `access_secrets.value_ciphertext` (AES-256-GCM, key from env);
 *   every other column holds a typed placeholder `⟦secret:<kind>:<sec_id>⟧` instead. The app
 *   role cannot SELECT the ciphertext column; only `reveal_access_secret()` returns it and it
 *   writes an `access_secret_reads` audit row (migration 0005).
 * - Full-text search (D-008): weighted `search_vector` columns generated from the scrubbed text
 *   with the `simple` (exact tokens like F.28, LST-7304) + `english` + `german` configs, GIN.
 */

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Native tsvector column (generated, never written by the app). */
export const tsvector = customType<{ data: string; driverData: string }>({
  dataType: () => 'tsvector',
});

export const FTS_CONFIGS = ['simple', 'english', 'german'] as const;
type FtsConfig = (typeof FTS_CONFIGS)[number];

type FtsWeight = 'A' | 'B' | 'C' | 'D';

/**
 * DDL cannot take bind parameters, so every SQL token of a generated column comes from a fixed
 * fragment or a quoted identifier of this allow-list; nothing is interpolated into SQL text.
 */
const FTS_CONFIG_SQL: Readonly<Record<FtsConfig, SQL>> = {
  simple: sql`'simple'::regconfig`,
  english: sql`'english'::regconfig`,
  german: sql`'german'::regconfig`,
};
const FTS_WEIGHT_SQL: Readonly<Record<FtsWeight, SQL>> = {
  A: sql`'A'`,
  B: sql`'B'`,
  C: sql`'C'`,
  D: sql`'D'`,
};
const FTS_COLUMNS = [
  'attachments_text',
  'attempted_actions_text',
  'availability_text',
  'body',
  'capabilities_text',
  'category',
  'check_in_hints',
  'city',
  'company',
  'correction',
  'department',
  'description',
  'excerpt',
  'from_name',
  'full_address',
  'headline',
  'id_reference',
  'location',
  'location_in_building',
  'name',
  'notes',
  'operational_notes',
  'original_recommendation',
  'problem_signature',
  'rationale',
  'sku',
  'speaker_name',
  'status_note',
  'subject',
  'summary',
  'symptom',
  'tags_text',
  'text_original',
  'title',
  'unit_number',
  'verification_method',
  'zip_code',
] as const;
type FtsColumn = (typeof FTS_COLUMNS)[number];

const allowed = <T extends string>(list: readonly T[], value: T): T => {
  if (!list.includes(value)) throw new Error('column is not in the SQL allow-list');
  return value;
};

/** Generated weighted tsvector over unqualified columns of the same table. */
const ftsOf = (parts: readonly (readonly [column: FtsColumn, weight: FtsWeight])[]): SQL =>
  sql.join(
    parts.flatMap(([column, weight]) =>
      FTS_CONFIGS.map(
        (cfg) =>
          sql`setweight(to_tsvector(${FTS_CONFIG_SQL[cfg]}, coalesce(${sql.identifier(allowed(FTS_COLUMNS, column))}, '')), ${FTS_WEIGHT_SQL[weight]})`,
      ),
    ),
    sql` || `,
  );

const searchVector = (parts: readonly (readonly [FtsColumn, FtsWeight])[]) =>
  tsvector('search_vector').generatedAlwaysAs(ftsOf(parts));

/** Where a row came from (D-001, D-016). Never contains secret values or hashes of them. */
export interface SourceLineage {
  readonly sourceSystem: 'arbio_data_pack' | 'station';
  readonly sourceFile: string | null;
  readonly sourceRecordId: string | null;
  /** JSON pointer inside the source record when the row is a part of it. */
  readonly sourcePath: string | null;
  readonly snapshotAt: string | null;
  readonly importBatchId: string | null;
  /** sha256 of the canonical (scrubbed) row content; drives idempotent upserts. */
  readonly contentSha256: string;
}

export const VISIBILITIES = ['guest', 'staff', 'restricted'] as const;
export type StoredVisibility = (typeof VISIBILITIES)[number];
export const FRESHNESS_STATES = ['current', 'stale_suspected', 'superseded'] as const;
export type FreshnessState = (typeof FRESHNESS_STATES)[number];
export const ACCESS_SECRET_KINDS = [
  'access_code',
  'door_code',
  'keybox_code',
  'locker_code',
  'wifi_password',
] as const;
export type AccessSecretKind = (typeof ACCESS_SECRET_KINDS)[number];
export const CONTACT_KINDS = [
  'team',
  'employee',
  'technician',
  'cleaner',
  'owner',
  'tool',
  'system',
  'building_management',
  'property_manager',
  'vendor',
] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const TURN_SPEAKERS = ['guest', 'assistant', 'staff', 'system'] as const;

const IN_LIST_COLUMNS = ['freshness_state', 'kind', 'speaker', 'visibility'] as const;

/**
 * `"<column>" in ('a', 'b')` for CHECK constraints: the column is a quoted identifier from an
 * allow-list and the values are parameters, inlined (escaped) by drizzle because DDL has no
 * bind parameters.
 */
const inList = (column: (typeof IN_LIST_COLUMNS)[number], values: readonly string[]): SQL =>
  sql`${sql.identifier(allowed(IN_LIST_COLUMNS, column))} in (${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )})`.inlineParams();

const operational = () => ({
  tenantId: text('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'restrict' }),
  createdAt: tz('created_at').notNull().defaultNow(),
  sourceLineage: jsonb('source_lineage').$type<SourceLineage>().notNull(),
});

/** Position in the source file, so reads can return records in their original order. */
const ordinal = () => integer('ordinal').notNull().default(0);
/** The scrubbed original record (no secrets; guest PII lives in `guests`). */
const packRecord = () => jsonb('pack_record').$type<Record<string, unknown>>();

// ---------------------------------------------------------------------------------------------
// Tenants and import runs
// ---------------------------------------------------------------------------------------------

export const tenants = pgTable(
  'tenants',
  {
    /** `ten_` + the 32 hex digits of the data pack's organisationId (see data/import/tenant.ts). */
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique('tenants_slug_unique'),
    name: text('name').notNull(),
    externalOrgId: text('external_org_id').unique('tenants_external_org_unique'),
    defaultTimezone: text('default_timezone').notNull(),
    defaultLanguage: text('default_language').notNull(),
    runtimeMode: text('runtime_mode').notNull().default('simulation'),
    createdAt: tz('created_at').notNull().defaultNow(),
    sourceLineage: jsonb('source_lineage').$type<SourceLineage>().notNull(),
  },
  (t) => [
    check('tenants_id_format', sql`${t.id} ~ '^ten_[0-9a-z]{8,40}$'`),
    check('tenants_runtime_mode_check', sql`${t.runtimeMode} in ('simulation', 'sandbox', 'live')`),
  ],
);

export const importRuns = pgTable(
  'import_runs',
  {
    ...operational(),
    id: text('id').notNull(),
    snapshotAt: tz('snapshot_at').notNull(),
    packChecksum: text('pack_checksum').notNull(),
    /** `_meta.json` (no secrets). */
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull(),
    fileChecksums: jsonb('file_checksums').$type<Record<string, string>>().notNull(),
  },
  (t) => [primaryKey({ name: 'import_runs_pk', columns: [t.tenantId, t.id] })],
);

// ---------------------------------------------------------------------------------------------
// Property hierarchy (city → property → building) and units
// ---------------------------------------------------------------------------------------------

export const properties = pgTable(
  'properties',
  {
    ...operational(),
    id: text('id').notNull(),
    layer: text('layer').notNull(),
    parentId: text('parent_id'),
    pmsId: text('pms_id').notNull(),
    idReference: text('id_reference').notNull(),
    name: text('name').notNull(),
    sku: text('sku'),
    cityName: text('city_name'),
    countryCode: text('country_code'),
    timeZone: text('time_zone').notNull(),
    fullAddress: text('full_address'),
    publicAddress: text('public_address'),
    zipCode: text('zip_code'),
    /** Street + house number, normalised, for resolving free-text references (emails). */
    streetKey: text('street_key'),
    operationalNotes: text('operational_notes'),
    checkInHints: text('check_in_hints'),
    houseRules: jsonb('house_rules').$type<unknown>(),
    accessSteps: jsonb('access_steps').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    faqs: jsonb('faqs').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    ordinal: ordinal(),
    packRecord: packRecord(),
    searchVector: searchVector([
      ['name', 'A'],
      ['id_reference', 'A'],
      ['sku', 'A'],
      ['full_address', 'A'],
      ['zip_code', 'A'],
      ['operational_notes', 'B'],
      ['check_in_hints', 'B'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'properties_pk', columns: [t.tenantId, t.id] }),
    unique('properties_tenant_pms_unique').on(t.tenantId, t.pmsId),
    foreignKey({
      name: 'properties_parent_fk',
      columns: [t.tenantId, t.parentId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check('properties_layer_check', sql`${t.layer} in ('city', 'property', 'building')`),
    index('properties_parent_idx').on(t.tenantId, t.parentId),
    index('properties_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const units = pgTable(
  'units',
  {
    ...operational(),
    id: text('id').notNull(),
    buildingId: text('building_id').notNull(),
    propertyId: text('property_id').notNull(),
    cityId: text('city_id').notNull(),
    pmsId: text('pms_id').notNull(),
    idReference: text('id_reference').notNull(),
    listingNumericId: integer('listing_numeric_id'),
    sku: text('sku'),
    name: text('name').notNull(),
    headline: text('headline'),
    description: text('description'),
    unitNumber: text('unit_number'),
    unitType: text('unit_type').notNull(),
    floor: integer('floor'),
    locationInBuilding: text('location_in_building'),
    maxOccupancy: integer('max_occupancy').notNull(),
    bedrooms: integer('bedrooms').notNull(),
    maxPetsAllowed: integer('max_pets_allowed').notNull(),
    timeZone: text('time_zone').notNull(),
    wifiSsid: text('wifi_ssid'),
    /**
     * access_secrets id of the wifi password (the value itself is only in the vault). Composite
     * deferred foreign key `units_wifi_secret_fk` in migration 0007 (drizzle cannot declare
     * DEFERRABLE; the vault row references the unit back).
     */
    wifiSecretId: text('wifi_secret_id'),
    operationalNotes: text('operational_notes'),
    technical: jsonb('technical').$type<unknown>(),
    facilities: jsonb('facilities').$type<unknown>(),
    faqs: jsonb('faqs').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    accessSteps: jsonb('access_steps').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    sourceUpdatedAt: tz('source_updated_at'),
    ordinal: ordinal(),
    packRecord: packRecord(),
    searchVector: searchVector([
      ['name', 'A'],
      ['id_reference', 'A'],
      ['unit_number', 'A'],
      ['sku', 'A'],
      ['operational_notes', 'B'],
      ['headline', 'C'],
      ['description', 'C'],
      ['location_in_building', 'D'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'units_pk', columns: [t.tenantId, t.id] }),
    unique('units_tenant_pms_unique').on(t.tenantId, t.pmsId),
    foreignKey({
      name: 'units_building_fk',
      columns: [t.tenantId, t.buildingId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'units_property_fk',
      columns: [t.tenantId, t.propertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'units_city_fk',
      columns: [t.tenantId, t.cityId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    index('units_building_idx').on(t.tenantId, t.buildingId),
    index('units_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const unitEquipment = pgTable(
  'unit_equipment',
  {
    ...operational(),
    id: text('id').notNull(),
    unitId: text('unit_id').notNull(),
    itemType: text('item_type').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    location: text('location'),
    brand: text('brand'),
    model: text('model'),
    status: text('status').notNull(),
    statusNote: text('status_note'),
    availabilityType: text('availability_type'),
    isOnDemand: boolean('is_on_demand').notNull().default(false),
    suppressed: boolean('suppressed').notNull().default(false),
    notes: text('notes'),
    instructions: jsonb('instructions').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    ordinal: ordinal(),
    searchVector: searchVector([
      ['name', 'A'],
      ['status_note', 'B'],
      ['notes', 'B'],
      ['description', 'C'],
      ['location', 'C'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'unit_equipment_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'unit_equipment_unit_fk',
      columns: [t.tenantId, t.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    check(
      'unit_equipment_status_check',
      sql`${t.status} in ('operational', 'out_of_order', 'maintenance', 'not_available', 'to_be_replaced')`,
    ),
    index('unit_equipment_unit_idx').on(t.tenantId, t.unitId),
  ],
);

// ---------------------------------------------------------------------------------------------
// Guests (PII, SEC-004: never full-text indexed) and reservations
// ---------------------------------------------------------------------------------------------

export const guests = pgTable(
  'guests',
  {
    ...operational(),
    id: text('id').notNull(),
    fullName: text('full_name'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    email: text('email'),
    phone: text('phone'),
    preferredLanguage: text('preferred_language'),
    country: text('country'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'guests_pk', columns: [t.tenantId, t.id] }),
    index('guests_email_idx').on(t.tenantId, sql`lower(${t.email})`),
  ],
);

export const reservations = pgTable(
  'reservations',
  {
    ...operational(),
    id: text('id').notNull(),
    unitId: text('unit_id').notNull(),
    guestId: text('guest_id'),
    externalId: text('external_id'),
    channelName: text('channel_name').notNull(),
    channelReservationId: text('channel_reservation_id'),
    lifecycleState: text('lifecycle_state').notNull(),
    paymentState: text('payment_state').notNull(),
    arrivalDate: date('arrival_date', { mode: 'string' }).notNull(),
    departureDate: date('departure_date', { mode: 'string' }).notNull(),
    checkInTime: text('check_in_time').notNull(),
    checkOutTime: text('check_out_time').notNull(),
    checkInAt: tz('check_in_at').notNull(),
    checkOutAt: tz('check_out_at').notNull(),
    timeZone: text('time_zone').notNull(),
    adults: integer('adults').notNull(),
    children: integer('children').notNull(),
    infants: integer('infants').notNull(),
    pets: integer('pets').notNull(),
    totalPriceMinor: integer('total_price_minor'),
    totalPaidMinor: integer('total_paid_minor'),
    currency: text('currency'),
    cancellationPolicy: text('cancellation_policy'),
    language: text('language'),
    reservationCreatedAt: tz('reservation_created_at'),
    cancelledAt: tz('cancelled_at'),
    guestNotes: text('guest_notes'),
    ordinal: ordinal(),
    /** Scrubbed record with the guest's PII fields removed (they are in `guests`). */
    packRecord: packRecord(),
    /** The removed guest PII sub-object, kept with the reservation for exact rehydration. */
    guestPii: jsonb('guest_pii').$type<Record<string, unknown>>(),
  },
  (t) => [
    primaryKey({ name: 'reservations_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'reservations_unit_fk',
      columns: [t.tenantId, t.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    foreignKey({
      name: 'reservations_guest_fk',
      columns: [t.tenantId, t.guestId],
      foreignColumns: [guests.tenantId, guests.id],
    }),
    index('reservations_unit_stay_idx').on(t.tenantId, t.unitId, t.checkInAt),
    index('reservations_guest_idx').on(t.tenantId, t.guestId),
  ],
);

// ---------------------------------------------------------------------------------------------
// Conversations and turns (D-003: one model for historical messages and live turns)
// ---------------------------------------------------------------------------------------------

export const conversations = pgTable(
  'conversations',
  {
    ...operational(),
    id: text('id').notNull(),
    externalId: text('external_id'),
    channel: text('channel').notNull(),
    channelDetail: text('channel_detail'),
    status: text('status').notNull().default('ended'),
    reservationId: text('reservation_id'),
    unitId: text('unit_id'),
    guestId: text('guest_id'),
    language: text('language'),
    hasUnreadMessages: boolean('has_unread_messages').notNull().default(false),
    startedAt: tz('started_at'),
    lastTurnAt: tz('last_turn_at'),
    ordinal: ordinal(),
    packRecord: packRecord(),
  },
  (t) => [
    primaryKey({ name: 'conversations_pk', columns: [t.tenantId, t.id] }),
    unique('conversations_external_unique').on(t.tenantId, t.externalId),
    foreignKey({
      name: 'conversations_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
    foreignKey({
      name: 'conversations_unit_fk',
      columns: [t.tenantId, t.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    foreignKey({
      name: 'conversations_guest_fk',
      columns: [t.tenantId, t.guestId],
      foreignColumns: [guests.tenantId, guests.id],
    }),
    check(
      'conversations_channel_check',
      sql`${t.channel} in ('voice', 'web_chat', 'staff_copilot', 'sms', 'whatsapp', 'email', 'ota_message', 'phone')`,
    ),
    index('conversations_reservation_idx').on(t.tenantId, t.reservationId),
    index('conversations_unit_idx').on(t.tenantId, t.unitId),
  ],
);

export const conversationTurns = pgTable(
  'conversation_turns',
  {
    ...operational(),
    id: text('id').notNull(),
    revision: integer('revision').notNull().default(1),
    conversationId: text('conversation_id').notNull(),
    externalId: text('external_id'),
    ordinal: ordinal(),
    speaker: text('speaker').notNull(),
    speakerName: text('speaker_name'),
    isAutomation: boolean('is_automation').notNull().default(false),
    /** Exactly what was written/said, with access secrets replaced by placeholders. */
    textOriginal: text('text_original').notNull(),
    language: text('language'),
    translation: jsonb('translation').$type<unknown>(),
    final: boolean('final').notNull().default(true),
    attachmentsText: text('attachments_text'),
    attachments: jsonb('attachments').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    observedAt: tz('observed_at').notNull(),
    acceptedAt: tz('accepted_at').notNull(),
    packRecord: packRecord(),
    searchVector: searchVector([
      ['text_original', 'B'],
      ['attachments_text', 'C'],
      ['speaker_name', 'D'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'conversation_turns_pk', columns: [t.tenantId, t.id, t.revision] }),
    foreignKey({
      name: 'conversation_turns_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }),
    check('conversation_turns_speaker_check', inList('speaker', TURN_SPEAKERS)),
    index('conversation_turns_conversation_idx').on(t.tenantId, t.conversationId, t.ordinal),
    index('conversation_turns_search_gin_idx').using('gin', t.searchVector),
  ],
);

// ---------------------------------------------------------------------------------------------
// Directory: staff, teams, vendors, cleaners, owners, building management (D-004)
// ---------------------------------------------------------------------------------------------

export interface ScheduleWindow {
  /** ISO weekdays, 1 = Monday. */
  readonly days: readonly number[];
  readonly from: string;
  readonly to: string;
  readonly mode: 'regular' | 'on_call';
}

export interface ReliabilityStats {
  readonly jobsAssigned: number;
  readonly jobsFinished: number;
  readonly finishedOnScheduledDay: number;
  readonly lastJobAt: string | null;
}

export const contacts = pgTable(
  'contacts',
  {
    ...operational(),
    id: text('id').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    company: text('company'),
    description: text('description'),
    parentId: text('parent_id'),
    city: text('city'),
    languages: jsonb('languages').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    capabilities: jsonb('capabilities').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    capabilitiesText: text('capabilities_text'),
    availabilityText: text('availability_text'),
    scheduleWindows: jsonb('schedule_windows')
      .$type<ScheduleWindow[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    reliability: jsonb('reliability').$type<ReliabilityStats>(),
    /** Phone numbers / e-mail addresses (PII): never indexed, never in evidence excerpts. */
    channels: jsonb('channels')
      .$type<{ type: string; value: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('active'),
    origin: text('origin').notNull(),
    ordinal: ordinal(),
    packRecord: packRecord(),
    searchVector: searchVector([
      ['name', 'A'],
      ['company', 'A'],
      ['capabilities_text', 'A'],
      ['description', 'B'],
      ['availability_text', 'C'],
      ['city', 'C'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'contacts_pk', columns: [t.tenantId, t.id] }),
    check('contacts_kind_check', inList('kind', CONTACT_KINDS)),
    check(
      'contacts_origin_check',
      sql`${t.origin} in ('people', 'point_of_contact', 'job_assignee')`,
    ),
    index('contacts_kind_idx').on(t.tenantId, t.kind),
    index('contacts_search_gin_idx').using('gin', t.searchVector),
  ],
);

/** Who is responsible for a property node or unit (owner, building management, Arbio PM). */
export const propertyContacts = pgTable(
  'property_contacts',
  {
    ...operational(),
    nodeId: text('node_id').notNull(),
    contactId: text('contact_id').notNull(),
    role: text('role').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'property_contacts_pk',
      columns: [t.tenantId, t.nodeId, t.contactId, t.role],
    }),
    foreignKey({
      name: 'property_contacts_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

// ---------------------------------------------------------------------------------------------
// Work orders (cleaning + repairs) and devices
// ---------------------------------------------------------------------------------------------

export const workOrders = pgTable(
  'work_orders',
  {
    ...operational(),
    id: text('id').notNull(),
    kind: text('kind').notNull(),
    department: text('department').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull(),
    statusName: text('status_name'),
    /** done | scheduled | unscheduled (no date, e.g. waiting for parts). */
    workState: text('work_state').notNull(),
    scheduledDate: date('scheduled_date', { mode: 'string' }),
    scheduledTime: text('scheduled_time'),
    scheduledAt: tz('scheduled_at'),
    finishedAt: tz('finished_at'),
    unitId: text('unit_id').notNull(),
    reservationId: text('reservation_id'),
    buildingId: text('building_id'),
    propertyId: text('property_id'),
    assigneeNames: jsonb('assignee_names').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    notes: text('notes'),
    ordinal: ordinal(),
    packRecord: packRecord(),
    searchVector: searchVector([
      ['name', 'A'],
      ['notes', 'B'],
      ['department', 'C'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'work_orders_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'work_orders_unit_fk',
      columns: [t.tenantId, t.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    foreignKey({
      name: 'work_orders_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
    foreignKey({
      name: 'work_orders_building_fk',
      columns: [t.tenantId, t.buildingId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'work_orders_property_fk',
      columns: [t.tenantId, t.propertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    check('work_orders_kind_check', sql`${t.kind} in ('cleaning', 'repair')`),
    check('work_orders_state_check', sql`${t.workState} in ('done', 'scheduled', 'unscheduled')`),
    index('work_orders_unit_idx').on(t.tenantId, t.unitId),
    index('work_orders_reservation_idx').on(t.tenantId, t.reservationId),
    index('work_orders_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const workOrderAssignees = pgTable(
  'work_order_assignees',
  {
    ...operational(),
    workOrderId: text('work_order_id').notNull(),
    contactId: text('contact_id').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'work_order_assignees_pk',
      columns: [t.tenantId, t.workOrderId, t.contactId],
    }),
    foreignKey({
      name: 'work_order_assignees_order_fk',
      columns: [t.tenantId, t.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }),
    foreignKey({
      name: 'work_order_assignees_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
  ],
);

/** Smart locks and pin pads. Deliberately no code column: codes are in access_secrets. */
export const devices = pgTable(
  'devices',
  {
    ...operational(),
    id: text('id').notNull(),
    provider: text('provider').notNull(),
    externalId: text('external_id'),
    name: text('name').notNull(),
    deviceType: text('device_type').notNull(),
    deviceKind: text('device_kind'),
    hasKeypad: boolean('has_keypad'),
    status: text('status').notNull(),
    batteryLevel: integer('battery_level'),
    lockState: text('lock_state'),
    lastSeenAt: tz('last_seen_at'),
    /** Property nodes / units whose check-in steps use this device. */
    nodeIds: text('node_ids').array().notNull().default(sql`'{}'::text[]`),
    servedUnitIds: text('served_unit_ids').array().notNull().default(sql`'{}'::text[]`),
    ordinal: ordinal(),
    packRecord: packRecord(),
  },
  (t) => [primaryKey({ name: 'devices_pk', columns: [t.tenantId, t.id] })],
);

// ---------------------------------------------------------------------------------------------
// Knowledge (versioned, effective dates, ai_eligible: D-012)
// ---------------------------------------------------------------------------------------------

export const knowledgeArticles = pgTable(
  'knowledge_articles',
  {
    ...operational(),
    id: text('id').notNull(),
    status: text('status').notNull(),
    aiEligible: boolean('ai_eligible').notNull(),
    visibility: text('visibility').notNull(),
    freshnessState: text('freshness_state').notNull().default('current'),
    /** Why the freshness state is not `current` (machine-made, no secrets). */
    freshnessReason: text('freshness_reason'),
    currentRevision: integer('current_revision').notNull(),
    title: text('title').notNull(),
    ordinal: ordinal(),
    packRecord: packRecord(),
  },
  (t) => [
    primaryKey({ name: 'knowledge_articles_pk', columns: [t.tenantId, t.id] }),
    check('knowledge_articles_visibility_check', inList('visibility', VISIBILITIES)),
    check('knowledge_articles_freshness_check', inList('freshness_state', FRESHNESS_STATES)),
  ],
);

export const knowledgeRevisions = pgTable(
  'knowledge_revisions',
  {
    ...operational(),
    articleId: text('article_id').notNull(),
    revision: integer('revision').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    tagsText: text('tags_text').notNull().default(''),
    body: text('body').notNull(),
    authoredAt: tz('authored_at').notNull(),
    authoredBy: text('authored_by'),
    effectiveFrom: tz('effective_from'),
    effectiveUntil: tz('effective_until'),
    supersededByRevision: integer('superseded_by_revision'),
    searchVector: searchVector([
      ['title', 'A'],
      ['tags_text', 'A'],
      ['summary', 'B'],
      ['body', 'B'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'knowledge_revisions_pk', columns: [t.tenantId, t.articleId, t.revision] }),
    foreignKey({
      name: 'knowledge_revisions_article_fk',
      columns: [t.tenantId, t.articleId],
      foreignColumns: [knowledgeArticles.tenantId, knowledgeArticles.id],
    }),
    index('knowledge_revisions_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const knowledgeLinks = pgTable(
  'knowledge_links',
  {
    ...operational(),
    articleId: text('article_id').notNull(),
    resourceId: text('resource_id').notNull(),
    resourceType: text('resource_type').notNull(),
    linkMode: text('link_mode').notNull(),
  },
  (t) => [
    primaryKey({ name: 'knowledge_links_pk', columns: [t.tenantId, t.articleId, t.resourceId] }),
    foreignKey({
      name: 'knowledge_links_article_fk',
      columns: [t.tenantId, t.articleId],
      foreignColumns: [knowledgeArticles.tenantId, knowledgeArticles.id],
    }),
    index('knowledge_links_resource_idx').on(t.tenantId, t.resourceId),
  ],
);

// ---------------------------------------------------------------------------------------------
// Ops mailbox and evaluation situations
// ---------------------------------------------------------------------------------------------

export const emails = pgTable(
  'emails',
  {
    ...operational(),
    id: text('id').notNull(),
    receivedAt: tz('received_at').notNull(),
    fromName: text('from_name'),
    fromEmail: text('from_email'),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    read: boolean('read').notNull().default(false),
    mailbox: text('mailbox'),
    resolvedPropertyId: text('resolved_property_id'),
    resolvedBuildingId: text('resolved_building_id'),
    resolvedUnitId: text('resolved_unit_id'),
    ordinal: ordinal(),
    packRecord: packRecord(),
    searchVector: searchVector([
      ['subject', 'A'],
      ['body', 'B'],
      ['from_name', 'C'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'emails_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'emails_resolved_property_fk',
      columns: [t.tenantId, t.resolvedPropertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'emails_resolved_building_fk',
      columns: [t.tenantId, t.resolvedBuildingId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'emails_resolved_unit_fk',
      columns: [t.tenantId, t.resolvedUnitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    index('emails_property_idx').on(t.tenantId, t.resolvedPropertyId),
    index('emails_search_gin_idx').using('gin', t.searchVector),
  ],
);

/** The 14 replayable situations (E-001 fixtures). Staff/eval only, never evidence. */
export const evalSituations = pgTable(
  'eval_situations',
  {
    ...operational(),
    id: text('id').notNull(),
    title: text('title').notNull(),
    ordinal: ordinal(),
    packRecord: packRecord(),
  },
  (t) => [primaryKey({ name: 'eval_situations_pk', columns: [t.tenantId, t.id] })],
);

// ---------------------------------------------------------------------------------------------
// Sources, evidence, evidence links (D-005, D-011, D-013, D-016)
// ---------------------------------------------------------------------------------------------

/** EvidenceSource.content as stored (built from scrubbed records). */
export type StoredSourceContent =
  | { readonly format: 'text'; readonly text: string }
  | {
      readonly format: 'messages';
      readonly messages: readonly {
        readonly at: string | null;
        readonly author: 'guest' | 'staff' | 'agent' | 'external' | 'system';
        readonly authorName: string | null;
        readonly text: string;
      }[];
    }
  | {
      readonly format: 'record';
      readonly fields: readonly { readonly label: string; readonly value: string }[];
    };

export interface StoredRedaction {
  readonly path: string;
  readonly reason: 'secret' | 'pii' | 'restricted';
}

const anchorColumns = () => ({
  reservationId: text('reservation_id'),
  /** Units the record is directly about (guest-audience scoping). */
  unitIds: text('unit_ids').array().notNull().default(sql`'{}'::text[]`),
  /** Every id the record relates to, expanded up the hierarchy (rsv, gst, unt, bld, prp, cty, sml, contacts). */
  anchorIds: text('anchor_ids').array().notNull().default(sql`'{}'::text[]`),
});

export const sources = pgTable(
  'sources',
  {
    ...operational(),
    id: text('id').notNull(),
    sourceType: text('source_type').notNull(),
    system: text('system').notNull(),
    externalRef: text('external_ref'),
    title: text('title').notNull(),
    visibility: text('visibility').notNull(),
    aiEligible: boolean('ai_eligible').notNull().default(true),
    version: integer('version').notNull().default(1),
    effectiveFrom: tz('effective_from'),
    effectiveUntil: tz('effective_until'),
    supersededBy: text('superseded_by'),
    freshnessState: text('freshness_state').notNull().default('current'),
    sourceTimestamp: tz('source_timestamp'),
    capturedAt: tz('captured_at').notNull(),
    contentHash: text('content_hash').notNull(),
    recordTable: text('record_table').notNull(),
    recordId: text('record_id').notNull(),
    ...anchorColumns(),
    content: jsonb('content').$type<StoredSourceContent>().notNull(),
    redactions: jsonb('redactions').$type<StoredRedaction[]>().notNull().default(sql`'[]'::jsonb`),
  },
  (t) => [
    primaryKey({ name: 'sources_pk', columns: [t.tenantId, t.id] }),
    unique('sources_record_unique').on(t.tenantId, t.recordTable, t.recordId),
    foreignKey({
      name: 'sources_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
    check('sources_visibility_check', inList('visibility', VISIBILITIES)),
    check('sources_freshness_check', inList('freshness_state', FRESHNESS_STATES)),
    check('sources_content_hash_format', sql`${t.contentHash} ~ '^sha256:[0-9a-f]{64}$'`),
  ],
);

export const evidence = pgTable(
  'evidence',
  {
    ...operational(),
    id: text('id').notNull(),
    sourceId: text('source_id').notNull(),
    sourceType: text('source_type').notNull(),
    visibility: text('visibility').notNull(),
    aiEligible: boolean('ai_eligible').notNull().default(true),
    freshnessState: text('freshness_state').notNull().default('current'),
    title: text('title').notNull(),
    /** Redacted excerpt (placeholders instead of secrets). */
    excerpt: text('excerpt').notNull(),
    startOffset: integer('start_offset'),
    endOffset: integer('end_offset'),
    path: text('path'),
    sourceTimestamp: tz('source_timestamp'),
    capturedAt: tz('captured_at').notNull(),
    contentHash: text('content_hash').notNull(),
    verifiedOutcome: boolean('verified_outcome'),
    /** Source authority multiplier for ranking (D-010): 1 = normal, < 1 = templates / routine. */
    authority: doublePrecision('authority').notNull().default(1),
    ...anchorColumns(),
    searchVector: searchVector([
      ['title', 'A'],
      ['excerpt', 'B'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'evidence_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'evidence_source_fk',
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [sources.tenantId, sources.id],
    }),
    foreignKey({
      name: 'evidence_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
    check('evidence_visibility_check', inList('visibility', VISIBILITIES)),
    check('evidence_freshness_check', inList('freshness_state', FRESHNESS_STATES)),
    index('evidence_source_idx').on(t.tenantId, t.sourceId),
    index('evidence_anchor_gin_idx').using('gin', t.anchorIds),
    index('evidence_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const evidenceLinks = pgTable(
  'evidence_links',
  {
    ...operational(),
    id: text('id').notNull(),
    evidenceId: text('evidence_id').notNull(),
    targetKind: text('target_kind').notNull(),
    targetId: text('target_id').notNull(),
    relation: text('relation').notNull(),
    score: doublePrecision('score'),
    rank: integer('rank'),
    relevanceReason: text('relevance_reason').notNull(),
    retrievalMethod: text('retrieval_method').notNull(),
    runId: text('run_id'),
    query: text('query'),
    createdBy: jsonb('created_by').$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    primaryKey({ name: 'evidence_links_pk', columns: [t.tenantId, t.id] }),
    unique('evidence_links_target_unique').on(
      t.tenantId,
      t.evidenceId,
      t.targetKind,
      t.targetId,
      t.relation,
    ),
    foreignKey({
      name: 'evidence_links_evidence_fk',
      columns: [t.tenantId, t.evidenceId],
      foreignColumns: [evidence.tenantId, evidence.id],
    }),
    check(
      'evidence_links_relation_check',
      sql`${t.relation} in ('supports', 'contradicts', 'context', 'cited')`,
    ),
    check(
      'evidence_links_target_check',
      sql`${t.targetKind} in ('case', 'problem', 'action', 'approval', 'run', 'resolution', 'claim')`,
    ),
    index('evidence_links_target_idx').on(t.tenantId, t.targetKind, t.targetId),
  ],
);

// ---------------------------------------------------------------------------------------------
// History: verified resolutions (D-006) and staff feedback (D-015)
// ---------------------------------------------------------------------------------------------

export const historicalResolutions = pgTable(
  'historical_resolutions',
  {
    ...operational(),
    id: text('id').notNull(),
    /** Station Resolution id (res_...) when the row comes from a verified case. */
    resolutionId: text('resolution_id'),
    caseId: text('case_id'),
    problemId: text('problem_id'),
    category: text('category').notNull(),
    objectLabel: text('object_label'),
    symptom: text('symptom').notNull(),
    problemSignature: text('problem_signature').notNull(),
    summary: text('summary').notNull(),
    outcome: text('outcome').notNull(),
    verified: boolean('verified').notNull(),
    verificationMethod: text('verification_method'),
    attemptedActions: jsonb('attempted_actions')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    attemptedActionsText: text('attempted_actions_text'),
    occurredAt: tz('occurred_at').notNull(),
    timeToResolveMinutes: integer('time_to_resolve_minutes'),
    costMinor: integer('cost_minor'),
    costCurrency: text('cost_currency'),
    reservationId: text('reservation_id'),
    unitId: text('unit_id'),
    buildingId: text('building_id'),
    propertyId: text('property_id'),
    deviceId: text('device_id'),
    contactIds: jsonb('contact_ids').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    workOrderId: text('work_order_id'),
    sourceId: text('source_id').notNull(),
    searchVector: searchVector([
      ['problem_signature', 'A'],
      ['category', 'A'],
      ['symptom', 'A'],
      ['summary', 'B'],
      ['attempted_actions_text', 'C'],
      ['verification_method', 'D'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'historical_resolutions_pk', columns: [t.tenantId, t.id] }),
    unique('historical_resolutions_resolution_unique').on(t.tenantId, t.resolutionId),
    foreignKey({
      name: 'historical_resolutions_source_fk',
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [sources.tenantId, sources.id],
    }),
    foreignKey({
      name: 'historical_resolutions_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
    foreignKey({
      name: 'historical_resolutions_unit_fk',
      columns: [t.tenantId, t.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    foreignKey({
      name: 'historical_resolutions_building_fk',
      columns: [t.tenantId, t.buildingId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'historical_resolutions_property_fk',
      columns: [t.tenantId, t.propertyId],
      foreignColumns: [properties.tenantId, properties.id],
    }),
    foreignKey({
      name: 'historical_resolutions_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    foreignKey({
      name: 'historical_resolutions_work_order_fk',
      columns: [t.tenantId, t.workOrderId],
      foreignColumns: [workOrders.tenantId, workOrders.id],
    }),
    check(
      'historical_resolutions_outcome_check',
      sql`${t.outcome} in ('resolved', 'not_resolved', 'unknown')`,
    ),
    index('historical_resolutions_unit_idx').on(t.tenantId, t.unitId),
    index('historical_resolutions_search_gin_idx').using('gin', t.searchVector),
  ],
);

export const feedback = pgTable(
  'feedback',
  {
    ...operational(),
    id: text('id').notNull(),
    caseId: text('case_id'),
    runId: text('run_id'),
    targetKind: text('target_kind').notNull(),
    targetId: text('target_id').notNull(),
    category: text('category').notNull(),
    originalRecommendation: text('original_recommendation'),
    correction: text('correction').notNull(),
    rationale: text('rationale').notNull(),
    createdBy: jsonb('created_by').$type<Record<string, unknown>>().notNull(),
    laterOutcome: jsonb('later_outcome').$type<Record<string, unknown>>(),
    sourceId: text('source_id').notNull(),
    searchVector: searchVector([
      ['rationale', 'A'],
      ['correction', 'A'],
      ['original_recommendation', 'C'],
    ]),
  },
  (t) => [
    primaryKey({ name: 'feedback_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'feedback_source_fk',
      columns: [t.tenantId, t.sourceId],
      foreignColumns: [sources.tenantId, sources.id],
    }),
    index('feedback_case_idx').on(t.tenantId, t.caseId),
    index('feedback_run_idx').on(t.tenantId, t.runId),
    index('feedback_search_gin_idx').using('gin', t.searchVector),
  ],
);

// ---------------------------------------------------------------------------------------------
// Access secret vault (SEC-005). Never joined into retrieval, never full-text indexed.
// ---------------------------------------------------------------------------------------------

/** Where a vaulted value was found (no values, only locations). */
export interface SecretOccurrence {
  readonly table: string;
  readonly recordId: string;
  readonly path: string;
}

export const accessSecrets = pgTable(
  'access_secrets',
  {
    ...operational(),
    id: text('id').notNull(),
    kind: text('kind').notNull(),
    /** structured = from a typed field (smart_locks.accessCodes, lock.defaultCode, wifi); detected = found in free text. */
    origin: text('origin').notNull(),
    externalRef: text('external_ref'),
    deviceId: text('device_id'),
    reservationId: text('reservation_id'),
    unitId: text('unit_id'),
    nodeId: text('node_id'),
    validFrom: tz('valid_from'),
    validUntil: tz('valid_until'),
    status: text('status').notNull(),
    /** `v1.<base64url(iv | ciphertext | tag)>`, AES-256-GCM. The app role cannot SELECT it. */
    valueCiphertext: text('value_ciphertext').notNull(),
    /** HMAC blind index (keyed), for de-duplication without decrypting. */
    valueFingerprint: text('value_fingerprint').notNull(),
    keyVersion: integer('key_version').notNull().default(1),
    occurrences: jsonb('occurrences')
      .$type<SecretOccurrence[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    ordinal: ordinal(),
    /** The scrubbed source record (structured access codes only; `code` is the placeholder). */
    packRecord: packRecord(),
  },
  (t) => [
    primaryKey({ name: 'access_secrets_pk', columns: [t.tenantId, t.id] }),
    // Scope columns are authorization-bearing (guest reveal checks reservation_id): each one
    // must point at a row of the same tenant. node_id is polymorphic (property node or unit) and
    // is checked by a trigger (migration 0007).
    foreignKey({
      name: 'access_secrets_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
    foreignKey({
      name: 'access_secrets_unit_fk',
      columns: [t.tenantId, t.unitId],
      foreignColumns: [units.tenantId, units.id],
    }),
    foreignKey({
      name: 'access_secrets_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    check('access_secrets_kind_check', inList('kind', ACCESS_SECRET_KINDS)),
    check('access_secrets_origin_check', sql`${t.origin} in ('structured', 'detected')`),
    check('access_secrets_id_format', sql`${t.id} ~ '^sec_[0-9a-f]{32}$'`),
    index('access_secrets_reservation_idx').on(t.tenantId, t.reservationId),
    index('access_secrets_fingerprint_idx').on(t.tenantId, t.valueFingerprint),
  ],
);

/** Append-only audit of every vault read (who, why, when; never the value). */
export const accessSecretReads = pgTable(
  'access_secret_reads',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    tenantId: text('tenant_id').notNull(),
    secretId: text('secret_id').notNull(),
    actor: jsonb('actor').$type<Record<string, unknown>>().notNull(),
    purpose: text('purpose').notNull(),
    correlationId: text('correlation_id'),
    readAt: tz('read_at').notNull().defaultNow(),
  },
  (t) => [index('access_secret_reads_secret_idx').on(t.tenantId, t.secretId)],
);
