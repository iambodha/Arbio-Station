import type { ArbioDataSource } from '../data/source.js';
import type { Proposal, ProposalStep, ProposalTrigger } from '../domain/agent.js';
import type { Reason, SourceRef } from '../domain/priority.js';
import type { IdGenerator } from '../shared/ids.js';
import { iso } from '../shared/time.js';

/** Small builders shared by the rule planner, the intent mapping and the S07 scenario. */

export const RULE_PLANNER_ID = 'rules@1';

/**
 * Steps of a proposal that opens a new ticket refer to it with this placeholder. Integration
 * opens the ticket first (splitNewTicketProposal) and records the rest on it.
 */
export const NEW_TICKET_REF = 'new';

/**
 * Guest messages are templates only (guest-view templates.ts). These keys exist in every
 * language; a guest_message step names one of them, never free text.
 */
export const GUEST_MESSAGE_TEMPLATES = [
  'received',
  'working',
  'bookingChange',
  'moveOffer',
  'needAnswer',
  'fixedConfirm',
  'resolved',
  'readyAt',
] as const;
export type GuestMessageTemplate = (typeof GUEST_MESSAGE_TEMPLATES)[number];

/** Which guest notice a template is (RecordGuestNotified kind). */
export const NOTICE_KIND: Readonly<
  Record<GuestMessageTemplate, 'first_response' | 'update' | 'offer' | 'question' | 'resolution'>
> = {
  received: 'first_response',
  working: 'update',
  bookingChange: 'offer',
  moveOffer: 'offer',
  needAnswer: 'question',
  fixedConfirm: 'update',
  resolved: 'resolution',
  readyAt: 'update',
};

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** Unique sources of all reasons, in first-seen order. */
export const sourcesOf = (reasons: readonly Reason[], extra: readonly SourceRef[] = []) => {
  const seen = new Map<string, SourceRef>();
  for (const s of [...reasons.flatMap((r) => r.sources), ...extra]) {
    const key = `${s.file}|${s.id}|${s.note ?? ''}`;
    if (!seen.has(key)) seen.set(key, s);
  }
  return [...seen.values()];
};

export interface ProposalDraft {
  readonly trigger: ProposalTrigger;
  readonly ticketId: string | null;
  readonly title: string;
  readonly summary: string;
  readonly steps: readonly ProposalStep[];
  readonly alternatives?: readonly {
    readonly id: string;
    readonly label: string;
    readonly steps: readonly ProposalStep[];
  }[];
  readonly reasons: readonly Reason[];
  readonly sources?: readonly SourceRef[];
  readonly confidence?: number | null;
}

export const buildProposal = (
  draft: ProposalDraft,
  ctx: { readonly ids: IdGenerator; readonly now: Date },
): Proposal => ({
  id: ctx.ids.next('pro'),
  createdAt: iso(ctx.now),
  plannerId: RULE_PLANNER_ID,
  trigger: draft.trigger,
  ticketId: draft.ticketId,
  title: clip(draft.title, 200),
  summary: clip(draft.summary, 500),
  steps: [...draft.steps],
  alternatives: (draft.alternatives ?? []).map((a) => ({ ...a, steps: [...a.steps] })),
  reasons: [...draft.reasons],
  sources: sourcesOf(draft.reasons, draft.sources ?? []),
  confidence: draft.confidence ?? null,
});

export const guestMessage = (
  ticketId: string,
  reservationId: string,
  templateKey: GuestMessageTemplate,
  data: ArbioDataSource,
): ProposalStep => ({
  kind: 'guest_message',
  ticketId,
  reservationId,
  templateKey,
  language: data.reservation(reservationId)?.guest.preferredLanguage ?? 'en',
});
