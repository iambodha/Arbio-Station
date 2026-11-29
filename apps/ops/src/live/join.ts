import { useCallback, useEffect, useRef, useState } from 'react';
import type { StaffClient } from '@arbio-station/api-client';
import { errorStatus, staff } from '../api';
import { VOICE_URL } from '../config';

export interface OperatorAccess {
  readonly conversationId: string;
  readonly voiceSessionId: string;
  /** Watch + mode control, for this one session only. */
  readonly operatorToken: string;
  /**
   * Optional second token with a speaking role (`human`) for the take-over microphone. Requested
   * in docs/product/CONTRACT_REQUESTS.md; when the voice server does not send it, staff can watch
   * and switch modes, and the app says that speaking is not available.
   */
  readonly speakerToken: string | null;
  readonly expiresAt: string;
}

export class VoiceJoinError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`voice operator: ${code} (${status})`);
    this.name = 'VoiceJoinError';
  }
}

/**
 * Staff login → API grant (`POST /conversations/:id/join`, ≤ 10 min, one session) → voice server
 * operator token (`POST /voice/api/sessions/:sid/operator { grant }`). No other way to get one.
 */
export async function joinAsOperator(
  conversationId: string,
  deps: { client?: Pick<StaffClient, 'joinConversation'>; fetch?: typeof fetch } = {},
): Promise<OperatorAccess> {
  const client = deps.client ?? staff();
  const f = deps.fetch ?? ((i: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(i, init));
  const grant = await client.joinConversation(conversationId);
  const res = await f(`${VOICE_URL}/api/sessions/${encodeURIComponent(grant.voiceSessionId)}/operator`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ grant: grant.grant }),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body || typeof body.operatorToken !== 'string') {
    const err = body?.error;
    const code = typeof err === 'string' ? err : typeof (err as { code?: unknown } | undefined)?.code === 'string' ? String((err as { code: string }).code) : `HTTP_${res.status}`;
    throw new VoiceJoinError(res.status, code);
  }
  return {
    conversationId,
    voiceSessionId: grant.voiceSessionId,
    operatorToken: body.operatorToken,
    speakerToken: typeof body.speakerToken === 'string' ? body.speakerToken : typeof body.humanToken === 'string' ? body.humanToken : null,
    expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : grant.expiresAt,
  };
}

export type JoinState =
  | { readonly kind: 'joining' }
  | { readonly kind: 'ready'; readonly access: OperatorAccess }
  /** 409: the conversation has ended; only the stored transcript is left. */
  | { readonly kind: 'ended' }
  | { readonly kind: 'error'; readonly error: unknown };

/** Joins on mount and joins again shortly before the token expires (grants live ≤ 10 min). */
export function useOperatorJoin(conversationId: string, enabled: boolean): { join: JoinState; retry(): void } {
  const [join, setJoin] = useState<JoinState>({ kind: 'joining' });
  const [n, setN] = useState(0);
  const retry = useCallback(() => setN((x) => x + 1), []);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setJoin((j) => (j.kind === 'ready' ? j : { kind: 'joining' }));
    joinAsOperator(conversationId).then(
      (access) => {
        if (!live) return;
        setJoin({ kind: 'ready', access });
        const ms = Date.parse(access.expiresAt) - Date.now() - 30_000;
        clearTimeout(timer.current);
        if (Number.isFinite(ms)) timer.current = setTimeout(() => setN((x) => x + 1), Math.max(10_000, ms));
      },
      (e: unknown) => {
        if (!live) return;
        setJoin(errorStatus(e) === 409 || (e instanceof VoiceJoinError && e.status === 409) ? { kind: 'ended' } : { kind: 'error', error: e });
      },
    );
    return () => {
      live = false;
      clearTimeout(timer.current);
    };
  }, [conversationId, enabled, n]);

  return { join, retry };
}
