import type {
  GuestReportAnswersSchema,
  GuestSignal,
  RequestContext,
  TurnAckSchema,
} from '@arbio-station/contracts';
import type { z } from 'zod';

export type TurnAck = z.infer<typeof TurnAckSchema>;

/** One guest turn the guest module hands to the central conversation pipeline. */
export interface GuestTurnInput {
  /** The guest's words, or the label of the button/form they used (never a classification). */
  readonly text: string;
  readonly language?: string;
  readonly observedAt: string;
  readonly signal?: GuestSignal;
  readonly about?: { readonly caseId?: string };
  readonly attachmentIds?: readonly string[];
  readonly report?: z.infer<typeof GuestReportAnswersSchema>;
}

/**
 * Port to the conversations module (W4): store the turn in the guest's web conversation, durably
 * ACK it (202) and start the central planner. Guest replies and stay requests go through here
 * (ownership.md: "replies/requests become conversation turns via conversations"); the guest module
 * never interprets, triages or opens cases itself. `idempotencyKey` is the caller's key, so a
 * retried HTTP request replays the same turn.
 */
export interface GuestConversationPort {
  submitGuestTurn(
    ctx: RequestContext,
    turn: GuestTurnInput,
    idempotencyKey: string,
  ): Promise<TurnAck>;
}
