import type { Ticket } from '@arbio-station/voice-contracts';

export type GuestStage = 'reported' | 'understood' | 'in_progress' | 'scheduled' | 'on_the_way' | 'fixed_pending_confirmation' | 'resolved' | 'waiting_on_you';
export const STAGE_ORDER: Exclude<GuestStage, 'waiting_on_you'>[] = ['reported', 'understood', 'in_progress', 'scheduled', 'on_the_way', 'fixed_pending_confirmation', 'resolved'];

/** The one place to adapt when the real ticket service lands (spec §6). */
export function mapTicketToGuestStage(t: Ticket): GuestStage {
  if (t.status !== 'resolved' && t.status !== 'closed' && t.timeline.filter(e => e.guestVisible).at(-1)?.text.startsWith('[on_the_way]')) return 'on_the_way';
  switch (t.status) {
    case 'new': return 'reported';
    case 'triaged': return 'understood';
    case 'assigned': case 'in-progress': return 'in_progress';
    case 'resolved': return 'fixed_pending_confirmation';
    case 'closed': return 'resolved';
    case 'waiting': {
      if (t.waitingOn === 'guest') return 'waiting_on_you';
      return t.dueBy ? 'scheduled' : 'in_progress';
    }
  }
}
