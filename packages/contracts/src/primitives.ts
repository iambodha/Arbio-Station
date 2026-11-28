import { z } from 'zod';
import { component } from './registry.js';

/** API convention: every instant is ISO-8601 in UTC with a `Z` suffix (no offsets on the wire). */
export const UtcTimestampSchema = component(
  'UtcTimestamp',
  z.iso.datetime(),
  'ISO-8601 instant in UTC with Z suffix, e.g. 2026-11-28T09:00:00.000Z.',
);
export type UtcTimestamp = z.infer<typeof UtcTimestampSchema>;

/** A calendar date in the property's time zone (stay dates), e.g. 2026-11-28. */
export const LocalDateSchema = component(
  'LocalDate',
  z.iso.date(),
  "Calendar date (YYYY-MM-DD) in the property's time zone.",
);
export type LocalDate = z.infer<typeof LocalDateSchema>;

export const LocalTimeSchema = component(
  'LocalTime',
  z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  "Wall-clock time (HH:MM, 24 h) in the property's time zone.",
);
export type LocalTime = z.infer<typeof LocalTimeSchema>;

export const TimeZoneSchema = component(
  'TimeZone',
  z.string().regex(/^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/),
  'IANA time zone, e.g. Europe/Berlin.',
);
export type TimeZone = z.infer<typeof TimeZoneSchema>;

export const LanguageTagSchema = component(
  'LanguageTag',
  z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/),
  'BCP 47 language tag, e.g. de, en-GB.',
);
export type LanguageTag = z.infer<typeof LanguageTagSchema>;

/** Money is integer minor units (cents) plus an ISO 4217 code. Never floats. */
export const MoneySchema = component(
  'Money',
  z.object({
    amountMinor: z.number().int().describe('Amount in minor units (cents).'),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }),
  'Money in integer minor units plus ISO 4217 currency.',
);
export type Money = z.infer<typeof MoneySchema>;

/** An arbitrary JSON object (tool inputs/results are validated against the tool's own schema). */
export const JsonObjectSchema = component(
  'JsonObject',
  z.record(z.string(), z.unknown()),
  'A JSON object whose shape is defined elsewhere (e.g. by a ToolDef input/result schema).',
);
export type JsonObject = z.infer<typeof JsonObjectSchema>;

/** Short human-readable text shown in UIs (titles, labels). */
export const ShortTextSchema = z.string().min(1).max(200);
/** Longer human-readable text (summaries, reasons, notes). */
export const LongTextSchema = z.string().min(1).max(4000);
