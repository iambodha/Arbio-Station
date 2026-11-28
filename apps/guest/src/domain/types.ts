import { z } from 'zod';

export const LocaleSchema = z.enum(['en', 'de', 'it', 'fr']);
export type Locale = z.infer<typeof LocaleSchema>;
export const LifecycleSchema = z.enum(['pre_arrival', 'during_stay', 'post_checkout']);
export type Lifecycle = z.infer<typeof LifecycleSchema>;

export const AccessCodeViewSchema = z.object({
  code: z.string(), lockId: z.string(), accessPoint: z.string(),
  validFrom: z.string(), validUntil: z.string(), status: z.string(),
});
export type AccessCodeView = z.infer<typeof AccessCodeViewSchema>;

const nullableStr = z.string().nullable();
export const GuestStayViewSchema = z.object({
  reservationId: z.string(), unitId: z.string(), guestFirstName: z.string(), locale: LocaleSchema,
  unitName: z.string(), floor: z.number().nullable(), city: z.string(), timeZone: z.string(),
  arrival: z.string(), departure: z.string(), checkInTime: z.string(), checkOutTime: z.string(),
  guests: z.object({ adults: z.number(), children: z.number(), infants: z.number(), pets: z.number() }),
  channel: z.string(), lifecycle: LifecycleSchema,
  night: z.object({ current: z.number(), total: z.number() }).nullable(),
  wifi: z.object({ ssid: z.string(), password: z.string(), routerLocation: nullableStr }).nullable(),
  technical: z.object({
    heating: z.string().optional(), boiler: z.string().optional(),
    water: z.string().optional(), electrical: z.string().optional(),
  }),
  amenities: z.array(z.object({
    id: z.string(), name: z.string(), location: nullableStr,
    status: z.enum(['operational', 'out_of_order', 'maintenance', 'not_available', 'to_be_replaced']),
    statusNote: nullableStr,
  })),
  houseRules: z.object({
    checkOutInstructions: z.array(z.object({ name: z.string(), description: z.string() })),
    garbage: nullableStr, quietHours: nullableStr, smoking: nullableStr, pets: nullableStr, parties: nullableStr,
  }),
  checkInSteps: z.array(z.object({
    id: z.string(), order: z.number(), name: z.string(),
    layer: z.enum(['property', 'building', 'unit']),
    instructions: z.array(z.string()), lockId: nullableStr,
  })),
  accessCodes: z.array(AccessCodeViewSchema),
  guideTips: z.array(z.object({ id: z.string(), title: z.string(), bodyMarkdown: z.string() })),
});
export type GuestStayView = z.infer<typeof GuestStayViewSchema>;
