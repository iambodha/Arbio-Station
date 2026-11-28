import type { GuestCaseView, GuestQuestion, Notice } from '../../clients/types';

export type HomeSlot =
  | { kind: 'answer'; caseId: string; question: GuestQuestion }
  | { kind: 'stage'; caseId: string; text: string }
  | { kind: 'notice'; notice: Notice }
  | null;

const SEVERITY = { safety: 3, disruption: 2, info: 1 } as const;

/** What the single status slot on Home shows: answer needed > open case > active notice > nothing. */
export function homeSlot(cases: GuestCaseView[], notices: Notice[]): HomeSlot {
  const ask = cases.find(c => c.question && !c.question.answeredOptionId);
  if (ask?.question) return { kind: 'answer', caseId: ask.id, question: ask.question };
  const open = cases.filter(c => c.stage !== 'resolved').sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  if (open) return { kind: 'stage', caseId: open.id, text: open.nextMoment ? `${open.title} · ${open.nextMoment.text}` : open.title };
  const notice = [...notices].sort((a, b) => SEVERITY[b.severity] - SEVERITY[a.severity])[0];
  return notice ? { kind: 'notice', notice } : null;
}
