import type { GuestCase } from '@arbio-station/contracts';
import { useCallback, useRef } from 'react';
import { getLocale } from '../i18n/i18n';
import { type GuestReplyBody, replyToCase, type TurnAck } from './guest';
import { newIdempotencyKey } from './ids';

export type ReplyKind = GuestCase['allowedReplies'][number];

/**
 * POST /v1/guest/cases/{caseId}/replies for one case. One intent = one frozen body + one
 * Idempotency-Key: retrying the same answer (after a timeout) sends the identical request, so the
 * server replays instead of storing a second reply. A different answer starts a new intent.
 */
export function useReplySender(caseId: string): (kind: ReplyKind, text?: string) => Promise<TurnAck> {
  const intent = useRef<{ fingerprint: string; key: string; body: GuestReplyBody } | null>(null);
  return useCallback(
    (kind: ReplyKind, text?: string) => {
      const fingerprint = `${caseId}\u0000${kind}\u0000${text ?? ''}`;
      if (intent.current?.fingerprint !== fingerprint) {
        intent.current = {
          fingerprint,
          key: newIdempotencyKey(),
          body: { kind, ...(text ? { text } : {}), language: getLocale(), observedAt: new Date().toISOString() },
        };
      }
      const current = intent.current;
      return replyToCase(caseId, current.body, current.key).then((ack) => {
        if (ack.processing !== 'failed' && intent.current === current) intent.current = null;
        return ack;
      });
    },
    [caseId],
  );
}
