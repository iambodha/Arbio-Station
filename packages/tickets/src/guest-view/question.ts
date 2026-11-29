import type { Case } from '../domain/case.js';
import type { IntentKind } from '../domain/intent.js';
import type { GuestLanguage } from './templates.js';

/** What the guest must answer on a ticket (templates only, no case text). */
export interface GuestViewQuestion {
  readonly kind: 'confirm_fixed' | 'confirm_move';
  readonly text: string;
  readonly answers: readonly { readonly label: string; readonly intent: IntentKind }[];
}

const TEXT: Readonly<
  Record<
    GuestLanguage,
    {
      readonly fixed: string;
      readonly yesFixed: string;
      readonly stillBroken: string;
      readonly move: string;
      readonly yesMove: string;
      readonly noMove: string;
    }
  >
> = {
  en: {
    fixed: 'Is it working again?',
    yesFixed: 'Yes, it works',
    stillBroken: 'No, still broken',
    move: 'Are you happy to move to the other apartment?',
    yesMove: 'Yes, I will move',
    noMove: 'No, I prefer to stay',
  },
  de: {
    fixed: 'Funktioniert es wieder?',
    yesFixed: 'Ja, es funktioniert',
    stillBroken: 'Nein, immer noch kaputt',
    move: 'Sind Sie einverstanden, in die andere Wohnung umzuziehen?',
    yesMove: 'Ja, ich ziehe um',
    noMove: 'Nein, ich bleibe lieber',
  },
};

/**
 * The question for this guest, or null. A reported fix (by a technician, a finished job or the
 * guest via the voice assistant) is confirmed only by the guest themselves (RULES.md "Closing");
 * a proposed move needs the guest's yes (HOW_WE_WORK §10.7).
 */
export const guestQuestionOf = (
  c: Case,
  reservationId: string,
  language: GuestLanguage,
): GuestViewQuestion | null => {
  if (!c.refs.reservationIds.includes(reservationId)) return null;
  const t = TEXT[language];
  if (c.status === 'fix_reported') {
    return {
      kind: 'confirm_fixed',
      text: t.fixed,
      answers: [
        { label: t.yesFixed, intent: 'guest_reports_fixed' },
        { label: t.stillBroken, intent: 'guest_reports_still_broken' },
      ],
    };
  }
  const move = c.actions.some(
    (a) =>
      (a.type === 'relocate_guest' || a.type === 'book_hotel') &&
      (a.state === 'approved' || a.state === 'executed') &&
      (a.params.reservationId ?? reservationId) === reservationId,
  );
  if (
    move &&
    c.fix.confirmedBy !== 'guest' &&
    !['closed', 'cancelled', 'merged'].includes(c.status)
  ) {
    return {
      kind: 'confirm_move',
      text: t.move,
      answers: [
        { label: t.yesMove, intent: 'guest_confirms_move' },
        { label: t.noMove, intent: 'guest_declines_move' },
      ],
    };
  }
  return null;
};
