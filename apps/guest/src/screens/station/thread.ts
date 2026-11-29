import type { TicketProposal } from '@arbio-station/voice-protocol';
import type { ChatMessage } from '../../clients/voice';

/** A ticket proposal as the card shows it: the server's state plus the guest's tap in flight. */
export type ProposalView = TicketProposal & {
  /** The guest tapped and we are waiting for the server's next status. */
  answering: boolean;
  /** The tap could not be sent (session not connected). */
  answerFailed: boolean;
};

export type ThreadItem = { kind: 'message'; message: ChatMessage } | { kind: 'proposal'; proposal: ProposalView };
export type Thread = readonly ThreadItem[];

export type ThreadAction =
  | { type: 'message'; message: ChatMessage }
  | { type: 'proposal'; proposal: TicketProposal }
  | { type: 'answering'; proposalId: string }
  | { type: 'answerFailed'; proposalId: string };

const idOf = (i: ThreadItem) => (i.kind === 'message' ? `m:${i.message.id}` : `p:${i.proposal.id}`);

/** Messages and proposal cards in one list, in order of first appearance; updates replace in place. */
export function threadReducer(thread: Thread, a: ThreadAction): Thread {
  if (a.type === 'message') {
    const at = thread.findIndex((i) => idOf(i) === `m:${a.message.id}`);
    const item: ThreadItem = { kind: 'message', message: a.message };
    return at < 0 ? [...thread, item] : thread.with(at, item);
  }
  const id = a.type === 'proposal' ? a.proposal.id : a.proposalId;
  const at = thread.findIndex((i) => idOf(i) === `p:${id}`);
  const prev = at >= 0 ? (thread[at] as Extract<ThreadItem, { kind: 'proposal' }>).proposal : null;
  if (a.type === 'proposal') {
    // Status events can arrive out of order after a reconnect: never go back to an older one.
    if (prev && Date.parse(a.proposal.updatedAt) < Date.parse(prev.updatedAt)) return thread;
    const moved = !prev || prev.status !== a.proposal.status;
    const next: ProposalView = { ...a.proposal, answering: moved ? false : (prev?.answering ?? false), answerFailed: false };
    const item: ThreadItem = { kind: 'proposal', proposal: next };
    return at < 0 ? [...thread, item] : thread.with(at, item);
  }
  if (!prev) return thread;
  const next: ProposalView = a.type === 'answering' ? { ...prev, answering: true, answerFailed: false } : { ...prev, answering: false, answerFailed: true };
  return thread.with(at, { kind: 'proposal', proposal: next });
}
