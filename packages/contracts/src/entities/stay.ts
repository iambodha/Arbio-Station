import { z } from 'zod';
import {
  BuildingIdSchema,
  GuestIdSchema,
  PropertyIdSchema,
  ReservationIdSchema,
  TenantIdSchema,
  UnitIdSchema,
} from '../ids.js';
import {
  LanguageTagSchema,
  LocalDateSchema,
  LocalTimeSchema,
  TimeZoneSchema,
  UtcTimestampSchema,
} from '../primitives.js';
import { component } from '../registry.js';

export const TenantSchema = component(
  'Tenant',
  z.object({
    id: TenantIdSchema,
    name: z.string().min(1).max(200),
    timeZone: TimeZoneSchema,
    defaultLanguage: LanguageTagSchema,
    createdAt: UtcTimestampSchema,
  }),
  'A workspace (operator). Every operational row and request carries a tenantId (SEC-001).',
);
export type Tenant = z.infer<typeof TenantSchema>;

export const GuestSchema = component(
  'Guest',
  z.object({
    id: GuestIdSchema,
    tenantId: TenantIdSchema,
    fullName: z.string().max(200).nullable(),
    preferredLanguage: LanguageTagSchema.nullable(),
    email: z.string().max(320).nullable(),
    phone: z.string().max(40).nullable(),
    createdAt: UtcTimestampSchema,
    updatedAt: UtcTimestampSchema,
  }),
  'A guest (PII; staff projections only, never in guest-facing or model-wide memory).',
);
export type Guest = z.infer<typeof GuestSchema>;

export const ReservationStatusSchema = component(
  'ReservationStatus',
  z.enum(['confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show']),
  'Reservation status as mastered by the PMS.',
);

export const StayBoundarySchema = component(
  'StayBoundary',
  z.object({
    date: LocalDateSchema,
    time: LocalTimeSchema,
    at: UtcTimestampSchema,
  }),
  'Check-in or check-out: local date and time in the property time zone, plus the UTC instant.',
);

export const ReservationSchema = component(
  'Reservation',
  z.object({
    id: ReservationIdSchema,
    tenantId: TenantIdSchema,
    guestId: GuestIdSchema.nullable(),
    unitId: UnitIdSchema,
    propertyId: PropertyIdSchema,
    buildingId: BuildingIdSchema.nullable(),
    status: ReservationStatusSchema,
    checkIn: StayBoundarySchema,
    checkOut: StayBoundarySchema,
    timeZone: TimeZoneSchema,
    channel: z
      .string()
      .min(1)
      .max(64)
      .describe('Booking channel, e.g. airbnb, booking_com, direct.'),
    bookingReference: z.string().max(100).nullable().describe('Staff only.'),
    party: z.object({
      adults: z.number().int().min(0),
      children: z.number().int().min(0),
      infants: z.number().int().min(0),
    }),
    language: LanguageTagSchema.nullable(),
    updatedAt: UtcTimestampSchema,
  }),
  'A reservation (system of record: PMS).',
);
export type Reservation = z.infer<typeof ReservationSchema>;

export const AddressSchema = component(
  'Address',
  z.object({
    line1: z.string().max(200),
    postalCode: z.string().max(20).nullable(),
    city: z.string().max(100),
    country: z.string().regex(/^[A-Z]{2}$/),
  }),
  'Postal address.',
);

export const PropertySchema = component(
  'Property',
  z.object({
    id: PropertyIdSchema,
    tenantId: TenantIdSchema,
    layer: z.enum(['city', 'property', 'building']),
    parentId: PropertyIdSchema.nullable(),
    name: z.string().min(1).max(200),
    address: AddressSchema.nullable(),
    timeZone: TimeZoneSchema,
    updatedAt: UtcTimestampSchema.nullable(),
  }),
  'A node of the property hierarchy (city → property → building).',
);
export type Property = z.infer<typeof PropertySchema>;

export const UnitSchema = component(
  'Unit',
  z.object({
    id: UnitIdSchema,
    tenantId: TenantIdSchema,
    propertyId: PropertyIdSchema.describe('Parent node (property or building).'),
    buildingId: BuildingIdSchema.nullable(),
    name: z.string().min(1).max(200),
    unitType: z.string().max(64),
    locationInBuilding: z.string().max(200).nullable(),
    maxOccupancy: z.number().int().min(0),
    bedrooms: z.number().int().min(0),
    timeZone: TimeZoneSchema,
  }),
  'A rentable unit (apartment).',
);
export type Unit = z.infer<typeof UnitSchema>;
