import type { CaseCategory, Ticket } from '@arbio-station/voice-contracts';
import { renderCaseMarkdown } from '../../domain/caseMarkdown';
import { mapTicketToGuestStage } from '../../domain/stage';
import { getLocale } from '../../i18n/i18n';
import type { GuestQuestion, UploadRef } from '../types';
import { SEEDS } from './seeds';
import { onCaseEvent } from './tickets';

type State = { tickets: Ticket[]; questions: Record<string, GuestQuestion>; meta: Record<string, { category: CaseCategory; photos: UploadRef[] }> };

// The tickets store is private to tickets.ts, so read its persisted copy (written synchronously before the hook fires).
function readState(): State {
  try {
    const raw = localStorage.getItem('arbio.tickets');
    if (raw) return JSON.parse(raw) as State;
  } catch { /* fall through to seeds */ }
  return SEEDS as unknown as State;
}

/** Regenerate the staff Markdown for a case. Errors are swallowed: the guest never sees this. */
export async function writeCaseMarkdown(caseId: string): Promise<void> {
  try {
    const s = readState();
    const t = s.tickets.find(x => x.id === caseId);
    if (!t?.reservationId) return;
    const q = s.questions[caseId];
    const markdown = renderCaseMarkdown(t, {
      reservationId: t.reservationId, unitId: t.unitId, guestStage: mapTicketToGuestStage(t), language: getLocale(),
      category: s.meta[caseId]?.category,
      quotes: t.timeline.filter(e => e.actor === 'guest').map(e => e.text),
      photos: s.meta[caseId]?.photos ?? [],
      decisions: q?.answeredOptionId && q.answeredAt
        ? [{ at: q.answeredAt, text: `${q.prompt} Answered: ${q.options.find(o => o.id === q.answeredOptionId)?.label ?? q.answeredOptionId}` }] : [],
    });
    await fetch(`/guest-api/cases/${encodeURIComponent(caseId)}/markdown`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reservationId: t.reservationId, markdown }),
    });
  } catch { /* best effort */ }
}

onCaseEvent(id => void writeCaseMarkdown(id));
