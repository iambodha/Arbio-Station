/**
 * Tie a phone conversation to a reservation (INTEGRATION.md §4 "Tying a conversation to a
 * reservation", D7). Matching the caller number gives an UNVERIFIED link; only a confirmed
 * booking reference (or arrival date + surname) makes it VERIFIED.
 */

export interface PackReservation {
  readonly resourceId: string;
  readonly externalId?: string | null;
  readonly channelReservationId?: string | null;
  readonly arrivalDate: string;
  readonly departureDate: string;
  readonly lifecycleState?: string;
  readonly guest?: { readonly phone?: string | null; readonly lastName?: string | null } | null;
}

export type Verification = 'verified' | 'unverified' | 'none';

export interface ConversationLink {
  readonly reservationId: string | null;
  readonly verification: Verification;
  /** How it was established; never contains personal data. */
  readonly method: 'guest_token' | 'phone_match_unconfirmed' | 'phone_booking_ref_confirmed' | 'none';
}

/** E.164-ish: strip spaces, dashes, dots, brackets; leading `00` → `+`. */
export function normalisePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim().replace(/[\s\-().\/]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!/^\+?\d{6,16}$/.test(s)) return null;
  return s;
}

const DAY_MS = 86_400_000;
const dayIndex = (isoDate: string): number => Math.floor(Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`) / DAY_MS);

/** Current = today within arrival−1 … departure+1 and not cancelled. */
export function isCurrent(r: PackReservation, today: string): boolean {
  if (r.lifecycleState && /cancel/i.test(r.lifecycleState)) return false;
  const t = dayIndex(today);
  return t >= dayIndex(r.arrivalDate) - 1 && t <= dayIndex(r.departureDate) + 1;
}

/** Unverified link from the caller number. Ambiguous (more than one match) → no link. */
export function matchCaller(
  reservations: readonly PackReservation[],
  callerNumber: string | null | undefined,
  today: string,
): ConversationLink {
  const caller = normalisePhone(callerNumber);
  if (!caller) return { reservationId: null, verification: 'none', method: 'none' };
  const hits = reservations.filter((r) => isCurrent(r, today) && normalisePhone(r.guest?.phone) === caller);
  if (hits.length !== 1 || !hits[0]) return { reservationId: null, verification: 'none', method: 'none' };
  return { reservationId: hits[0].resourceId, verification: 'unverified', method: 'phone_match_unconfirmed' };
}

const norm = (s: string | null | undefined): string =>
  (s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/gi, '').toLowerCase();

export interface ConfirmationClaim {
  readonly bookingReference?: string;
  readonly arrivalDate?: string;
  readonly surname?: string;
}

/**
 * Promote an unverified phone link: booking reference (channelReservationId or externalId), or
 * arrival date + surname, must match the SAME reservation the number matched.
 */
export function confirmCaller(
  reservations: readonly PackReservation[],
  link: ConversationLink,
  claim: ConfirmationClaim,
): ConversationLink {
  if (link.verification !== 'unverified' || !link.reservationId) return link;
  const r = reservations.find((x) => x.resourceId === link.reservationId);
  if (!r) return link;
  const ref = norm(claim.bookingReference);
  const refOk = ref.length >= 4 && (ref === norm(r.channelReservationId) || ref === norm(r.externalId));
  const dateOk = Boolean(claim.arrivalDate) && claim.arrivalDate?.slice(0, 10) === r.arrivalDate.slice(0, 10);
  const nameOk = norm(claim.surname).length > 0 && norm(claim.surname) === norm(r.guest?.lastName);
  if (refOk || (dateOk && nameOk)) {
    return { reservationId: r.resourceId, verification: 'verified', method: 'phone_booking_ref_confirmed' };
  }
  return link;
}
