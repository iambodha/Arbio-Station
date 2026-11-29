import type { GuestReportAnswersSchema } from '@arbio-station/contracts';
import type { z } from 'zod';
import { isNotImplemented, isOutcomeUnknown } from './errors';
import { createConversation, type SubmitTurnBody, submitTurn, type TurnAck } from './guest';
import { newIdempotencyKey, newTurnId } from './ids';

/**
 * A guest's typed words as ONE conversation turn (report form, emergency, Station typing):
 * POST /v1/conversations (web_chat) once, then POST /v1/conversations/{id}/turns with
 * Idempotency-Key `<turnId>:1`. The raw text goes as `text.original`; the form's answers go as
 * `report` (category hint, stated urgency, what was tried). No local triage or priority.
 */

export type GuestReportAnswers = z.infer<typeof GuestReportAnswersSchema>;

/** A web_chat conversation for this screen. The key makes a retried create a replay, not a second one. */
export interface ConversationRef {
  readonly key: string;
  readonly language: string | undefined;
  id: string | null;
}
export const newConversationRef = (language?: string): ConversationRef => ({ key: newIdempotencyKey(), language, id: null });

/** One turn, frozen when the guest sends it: every retry sends the very same body and key. */
export interface TurnDraft {
  readonly turnId: string;
  readonly observedAt: string;
  readonly text: string;
  readonly report?: GuestReportAnswers;
  readonly attachmentIds?: readonly string[];
}
export const newTurnDraft = (input: { text: string; report?: GuestReportAnswers; attachmentIds?: readonly string[] }): TurnDraft => ({
  turnId: newTurnId(),
  observedAt: new Date().toISOString(),
  ...input,
});

export type TurnOutcome =
  | { readonly kind: 'accepted'; readonly ack: TurnAck }
  /** No answer / timeout / 5xx: may or may not be stored. Say "pending", retry with the same draft. */
  | { readonly kind: 'pending' }
  /** 501: the conversations module is not built yet. Say so, offer alternatives. */
  | { readonly kind: 'not_available' }
  | { readonly kind: 'failed'; readonly error: unknown };

export function outcomeOfError(error: unknown): TurnOutcome {
  if (isNotImplemented(error)) return { kind: 'not_available' };
  if (isOutcomeUnknown(error)) return { kind: 'pending' };
  return { kind: 'failed', error };
}

/** The conversation id, creating the conversation on first use (throws GuestApiError). */
export async function ensureConversation(ref: ConversationRef): Promise<string> {
  if (ref.id) return ref.id;
  const created = await createConversation({ channel: 'web_chat', ...(ref.language ? { language: ref.language } : {}) }, ref.key);
  ref.id = created.conversation.id;
  return ref.id;
}

export function turnBody(draft: TurnDraft): SubmitTurnBody {
  return {
    schemaVersion: 1,
    turnId: draft.turnId,
    revision: 1,
    speaker: 'guest',
    text: { original: draft.text },
    final: true,
    observedAt: draft.observedAt,
    ...(draft.report ? { report: draft.report } : {}),
    ...(draft.attachmentIds && draft.attachmentIds.length > 0 ? { attachmentIds: [...draft.attachmentIds] } : {}),
  };
}

/** Sends (or re-sends) `draft`. Never throws: the outcome says what to tell the guest. */
export async function sendTurn(ref: ConversationRef, draft: TurnDraft): Promise<TurnOutcome> {
  try {
    const conversationId = await ensureConversation(ref);
    const ack = await submitTurn(conversationId, turnBody(draft));
    return { kind: 'accepted', ack };
  } catch (error) {
    return outcomeOfError(error);
  }
}
