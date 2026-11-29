import type { GuestTicket } from '@arbio-station/api-client';

/** Steps the guest sees for an issue, from the API's guest-facing status (no invented steps). */
export type GuestStage = 'reported' | 'in_progress' | 'scheduled' | 'waiting_on_you' | 'fixed_pending_confirmation' | 'resolved';
export type Step = Exclude<GuestStage, 'waiting_on_you'>;
export const STAGE_ORDER: readonly Step[] = ['reported', 'in_progress', 'scheduled', 'fixed_pending_confirmation', 'resolved'];

export function stageOf(t: Pick<GuestTicket, 'status' | 'timeWindow'>): GuestStage {
  switch (t.status) {
    case 'received':
      return 'reported';
    case 'working_on_it':
      return 'in_progress';
    case 'waiting_for_partner':
      return t.timeWindow ? 'scheduled' : 'in_progress';
    case 'waiting_for_you':
      return 'waiting_on_you';
    case 'fixed_please_confirm':
      return 'fixed_pending_confirmation';
    case 'resolved':
    case 'closed':
      return 'resolved';
  }
}

export const isOpen = (t: Pick<GuestTicket, 'status'>) => t.status !== 'resolved' && t.status !== 'closed';

/** The ticket that needs the guest's answer first (oldest open question with answers), if any. */
export function needsAnswer<T extends Pick<GuestTicket, 'question' | 'status' | 'updatedAt'>>(tickets: readonly T[]): T | undefined {
  return [...tickets]
    .filter((t) => t.question && t.question.answers.length > 0 && isOpen(t))
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))[0];
}

/** Newest first. */
export const byUpdated = <T extends { updatedAt: string }>(list: readonly T[]): T[] =>
  [...list].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
