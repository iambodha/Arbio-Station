/**
 * Phone conversations (INTEGRATION.md §4.2, D7): caller number → unverified link; confirmed
 * booking reference (or arrival date + surname) → verified, then a guest token from the API.
 * The phone transport calls these; the caller number and the claim are never logged.
 */
import type { ArbioBridge } from './bridge.ts';
import { confirmCaller, matchCaller, type ConfirmationClaim, type ConversationLink, type PackReservation } from './reservations.ts';

export function linkPhoneCall(
  bridge: ArbioBridge,
  reservations: readonly PackReservation[],
  sessionId: string,
  callerNumber: string | null | undefined,
  today: string,
): ConversationLink {
  const link = matchCaller(reservations, callerNumber, today);
  bridge.setLink(sessionId, link);
  return link;
}

/** True when the caller is now verified and a guest token was obtained (status read-back allowed). */
export async function confirmPhoneCaller(
  bridge: ArbioBridge,
  reservations: readonly PackReservation[],
  sessionId: string,
  claim: ConfirmationClaim,
): Promise<boolean> {
  const current = bridge.getLink(sessionId);
  if (!current) return false;
  const next = confirmCaller(reservations, current, claim);
  if (next.verification !== 'verified') return false;
  bridge.setLink(sessionId, next);
  return bridge.obtainGuestToken(sessionId);
}
