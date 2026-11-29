import type { GuestCase } from '@arbio-station/contracts';
import type { Ticket } from '@arbio-station/voice-contracts';

/** Compatibility for the isolated legacy demo; production renders server stages. */
export type GuestStage = 'reported' | 'understood' | 'in_progress' | 'scheduled' | 'on_the_way' | 'fixed_pending_confirmation' | 'resolved' | 'waiting_on_you';
export const STAGE_ORDER: Exclude<GuestStage, 'waiting_on_you'>[] = ['reported', 'understood', 'in_progress', 'scheduled', 'on_the_way', 'fixed_pending_confirmation', 'resolved'];
export function mapTicketToGuestStage(t: Ticket): GuestStage {
  if (t.status !== 'resolved' && t.status !== 'closed' && t.timeline.filter(e => e.guestVisible).at(-1)?.text.startsWith('[on_the_way]')) return 'on_the_way';
  switch (t.status) {
    case 'new': return 'reported';
    case 'triaged': return 'understood';
    case 'assigned': case 'in-progress': return 'in_progress';
    case 'resolved': return 'fixed_pending_confirmation';
    case 'closed': return 'resolved';
    case 'waiting': return t.waitingOn === 'guest' ? 'waiting_on_you' : t.dueBy ? 'scheduled' : 'in_progress';
  }
}

/**
 * List helpers over the server's GuestCase. The guest-facing status, stages and allowed replies
 * come from the API; nothing here reconstructs them.
 */

const CLOSED: ReadonlySet<GuestCase['status']> = new Set(['resolved', 'closed']);

export const isOpen = (c: Pick<GuestCase, 'status'>): boolean => !CLOSED.has(c.status);

/** Newest update first. */
export const byUpdated = <T extends Pick<GuestCase, 'updatedAt'>>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

/** The open case that needs the guest's answer (newest first), if any. */
export const needsAnswer = (list: readonly GuestCase[]): GuestCase | undefined =>
  byUpdated(list.filter((c) => isOpen(c) && c.needsGuestAction))[0];

export type DotTone = 'lime' | 'ink' | 'amber';
/** Lime = your turn, ink = done, amber = in progress. */
export const toneOf = (c: Pick<GuestCase, 'status' | 'needsGuestAction'>): DotTone =>
  !isOpen(c) ? 'ink' : c.needsGuestAction ? 'lime' : 'amber';
