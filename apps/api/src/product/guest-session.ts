import { createHash, timingSafeEqual } from 'node:crypto';
import type { PmsAdapter } from '@arbio-station/tickets';
import { z } from 'zod';

/**
 * Guest sign-in by booking reference + last name (like airline check-in): a guessed reference
 * alone reveals nothing. Pure matching helpers; the route lives in app.ts next to the other
 * token issuers.
 */

export const GuestSessionBodySchema = z.strictObject({
  bookingRef: z.string().trim().min(1).max(64),
  lastName: z.string().trim().min(1).max(100),
});

/** Case-insensitive, spaces and dashes ignored. */
export const normalizeRef = (s: string): string => s.replace(/[\s-]+/g, '').toUpperCase();

/** Case- and accent-insensitive (combining marks stripped, ß = ss). */
export const normalizeName = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** Stable, non-reversible id of a booking reference for audit lines and rate-limit keys. */
export const refHash = (ref: string): string =>
  createHash('sha256')
    .update(`bookingref:${normalizeRef(ref)}`)
    .digest('hex')
    .slice(0, 16);

/** Reservation ids whose booking reference and last name both match (always compares the same work). */
export const matchReservations = (
  data: PmsAdapter,
  bookingRef: string,
  lastName: string,
): string[] => {
  const ref = normalizeRef(bookingRef);
  const name = normalizeName(lastName);
  // Validate after normalising: input that is empty once normalised never matches anything.
  if (ref === '' || name === '') return [];
  const wanted = digest(name);
  const hits: string[] = [];
  for (const unit of data.units()) {
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      const own = (r as { channelReservationId?: unknown }).channelReservationId;
      if (typeof own !== 'string') continue;
      const storedRef = normalizeRef(own);
      if (storedRef === '' || storedRef !== ref) continue;
      const stored = normalizeName(r.guest.lastName);
      if (stored === '' || !timingSafeEqual(digest(stored), wanted)) continue;
      hits.push(r.resourceId);
    }
  }
  return hits;
};
