import type { GuestQuestion, GuestTicket } from '@arbio-station/api-client';
import { useSyncExternalStore } from 'react';
import { guestApi, newIntentId } from './guest';

/**
 * Answers to a ticket's `question` go to POST /guest/intents as `question.answers[].intent`.
 * The API turns them into a proposal for staff, so the question can stay on the ticket for a while;
 * we remember in this tab what the guest answered and show that instead of the buttons again.
 */
const KEY = 'arbio.answered';
const questionKey = (t: Pick<GuestTicket, 'ticketId' | 'question'>) => `${t.ticketId}|${t.question?.kind}|${t.question?.text}`;

let answered: Record<string, string> = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
})();
const subs = new Set<() => void>();
const save = () => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(answered));
  } catch {
    /* storage blocked: remembered for this page only */
  }
  for (const cb of subs) cb();
};

/** Sends the answer. Rejects (and remembers nothing) when the API refuses it. */
export async function answerQuestion(ticket: GuestTicket, answer: GuestQuestion['answers'][number]): Promise<void> {
  await guestApi().intent({ intentId: newIntentId(), kind: answer.intent, ticketId: ticket.ticketId });
  answered = { ...answered, [questionKey(ticket)]: answer.label };
  save();
}

const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};
const snapshot = () => answered;

/** What the guest answered to this ticket's current question in this tab, if anything. */
export function useAnswered(ticket: Pick<GuestTicket, 'ticketId' | 'question'> | null | undefined): string | null {
  const all = useSyncExternalStore(subscribe, snapshot, snapshot);
  return ticket?.question ? (all[questionKey(ticket)] ?? null) : null;
}
