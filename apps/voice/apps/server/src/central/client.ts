/**
 * The voice server's only line to Station's operational authority: the central conversations
 * API (`/v1/conversations`, packages/contracts api/operations.ts). Voice sends RAW final turns
 * and renders what comes back; it never categorises, correlates, creates tickets or plans.
 * Every call carries the guest's own bearer token, so the API derives the scope (reservation)
 * from the credential, never from anything voice says.
 */

export interface TurnAck {
  readonly accepted: true;
  readonly processing?: 'done' | 'failed' | 'none';
  readonly conversationId: string;
  readonly turnId: string;
  readonly revision: number;
  readonly duplicate: boolean;
  readonly runId: string | null;
  readonly caseIds: readonly string[];
  readonly problemIds: readonly string[];
  readonly nextCursor: string;
  readonly acknowledgement: { readonly text: string; readonly language: string } | null;
}

/** One ConversationStreamEvent frame (guest-safe; see contracts api/streams.ts). */
export interface ConversationFrame {
  readonly id: string;
  readonly type: string;
  readonly occurredAt: string;
  readonly data: Record<string, unknown>;
}

export interface SubmitTurnBody {
  readonly schemaVersion: 1;
  readonly turnId: string;
  readonly revision: number;
  readonly speaker: 'guest';
  readonly text: {
    readonly original: string;
    readonly language?: string;
    readonly translation?: { text: string; language: string; provider?: string };
  };
  readonly final: true;
  readonly observedAt: string;
  readonly about?: { caseId?: string; problemId?: string };
  readonly signal?: { kind: 'confirm_fixed' | 'still_broken' | 'request_human' | 'confirm_move' | 'decline_move'; caseId: string; problemId: string | null };
  readonly asr?: { provider: string; model?: string; confidence?: number };
  readonly trace?: { sessionId?: string; providerTurnRef?: string; epoch?: number };
}

/** A failed central call. `retryable`: network/timeout/5xx/429 → retry the SAME turn id. */
export class CentralError extends Error {
  constructor(
    readonly status: number | null,
    readonly type: string,
    readonly retryable: boolean,
  ) {
    super(`central ${status ?? 'network'} ${type}`);
    this.name = 'CentralError';
  }
}

export interface CentralConversationScope {
  readonly verification?: 'verified' | 'unverified' | 'staff';
  readonly reservationId?: string | null;
  readonly unitId?: string | null;
  readonly propertyId?: string | null;
}

export interface OpenedConversation {
  readonly conversationId: string;
  readonly cursor: string;
  readonly status?: string;
  readonly unitId?: string | null;
  readonly reservationId?: string | null;
  readonly verification?: 'verified' | 'unverified' | 'staff';
  readonly scope?: CentralConversationScope;
}

export type CentralOpenedConversation = OpenedConversation;

export interface CentralApi {
  openConversation(
    guestToken: string,
    body: {
      readonly channel: 'voice' | 'web_chat';
      readonly language?: string;
      readonly provider?: { name: string; sessionRef: string };
      readonly clientRef?: string;
      readonly confirmBeforeCase?: boolean;
    },
  ): Promise<OpenedConversation>;
  getConversation?(guestToken: string, conversationId: string): Promise<OpenedConversation>;
  getGuestStay?(guestToken: string): Promise<Record<string, unknown> | null>;
  submitTurn(guestToken: string, conversationId: string, body: SubmitTurnBody): Promise<TurnAck>;
  endConversation(guestToken: string, conversationId: string, reason: string): Promise<void>;
  /**
   * Reads the conversation stream after `cursor` until the stream ends or `signal` aborts.
   * Resolves with the last cursor seen (the caller reconnects with it).
   */
  streamEvents(
    guestToken: string,
    conversationId: string,
    cursor: string,
    onFrame: (frame: ConversationFrame) => void,
    signal: AbortSignal,
  ): Promise<string>;
}

export interface CentralApiOptions {
  /** e.g. http://127.0.0.1:8787 (no trailing /v1). */
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** Per-request timeout for JSON calls (the turn call includes central interpretation). */
  readonly timeoutMs?: number;
}

export const DEFAULT_CENTRAL_TIMEOUT_MS = 45_000;

const ORIGINLESS = { accept: 'application/json' } as const;

function buildOpenedConversation(
  conversationId: string,
  cursor: string,
  status?: string,
  rawScope?: CentralConversationScope | null,
): OpenedConversation {
  const scope = rawScope ?? undefined;
  return {
    conversationId,
    cursor,
    ...(status ? { status } : {}),
    ...(typeof scope?.unitId === 'string' && scope.unitId ? { unitId: scope.unitId } : {}),
    ...(typeof scope?.reservationId === 'string' && scope.reservationId ? { reservationId: scope.reservationId } : {}),
    ...(scope?.verification ? { verification: scope.verification } : {}),
    ...(scope ? { scope } : {}),
  };
}

export function createCentralApi(options: CentralApiOptions): CentralApi {
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CENTRAL_TIMEOUT_MS;

  const call = async <T>(
    guestToken: string,
    method: 'POST' | 'GET',
    path: string,
    body: unknown,
    idempotencyKey: string | null,
    expected: number,
  ): Promise<T> => {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          ...ORIGINLESS,
          authorization: `Bearer ${guestToken}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new CentralError(null, 'network', true);
    }
    if (res.status !== expected) {
      let type = 'unexpected_status';
      try {
        const problem = (await res.json()) as { type?: unknown };
        if (typeof problem.type === 'string') type = problem.type.slice(0, 64);
      } catch {
        // Not problem+json: keep the generic type (never echo bodies).
      }
      const retryable = res.status >= 500 || res.status === 429 || res.status === 408;
      throw new CentralError(res.status, type, retryable);
    }
    if (expected === 204) return undefined as T;
    return (await res.json()) as T;
  };

  return {
    async openConversation(guestToken, body) {
      const created = await call<{
        conversation: { id: string; status?: string; scope?: CentralConversationScope | null };
        eventsCursor: string;
      }>(
        guestToken,
        'POST',
        '/v1/conversations',
        body,
        `open:${body.provider?.sessionRef ?? body.clientRef ?? Date.now()}`,
        201,
      );
      return buildOpenedConversation(
        created.conversation.id,
        created.eventsCursor,
        created.conversation.status,
        created.conversation.scope,
      );
    },
    async getConversation(guestToken, conversationId) {
      const encoded = encodeURIComponent(conversationId);
      try {
        const statusRes = await call<{
          conversation: { id: string; status?: string; scope?: CentralConversationScope | null };
          cursor?: string;
        }>(guestToken, 'GET', `/v1/conversations/${encoded}/status`, undefined, null, 200);
        return buildOpenedConversation(
          statusRes.conversation.id,
          typeof statusRes.cursor === 'string' ? statusRes.cursor : '0',
          statusRes.conversation.status,
          statusRes.conversation.scope,
        );
      } catch (error) {
        if (!(error instanceof CentralError) || error.status !== 404) throw error;
      }
      const conv = await call<{ id: string; status?: string; scope?: CentralConversationScope | null }>(
        guestToken,
        'GET',
        `/v1/conversations/${encoded}`,
        undefined,
        null,
        200,
      );
      return buildOpenedConversation(conv.id, '0', conv.status, conv.scope);
    },
    async getGuestStay(guestToken) {
      const stay = await call<Record<string, unknown>>(
        guestToken,
        'GET',
        '/v1/guest/stay',
        undefined,
        null,
        200,
      );
      return typeof stay === 'object' && stay !== null ? stay : null;
    },
    submitTurn(guestToken, conversationId, body) {
      return call<TurnAck>(
        guestToken,
        'POST',
        `/v1/conversations/${encodeURIComponent(conversationId)}/turns`,
        body,
        `${body.turnId}:${body.revision}`,
        202,
      );
    },
    async endConversation(guestToken, conversationId, reason) {
      await call(
        guestToken,
        'POST',
        `/v1/conversations/${encodeURIComponent(conversationId)}/end`,
        { reason },
        `end:${conversationId}`,
        200,
      );
    },
    async streamEvents(guestToken, conversationId, cursor, onFrame, signal) {
      let last = cursor;
      let res: Response;
      try {
        res = await doFetch(
          `${base}/v1/conversations/${encodeURIComponent(conversationId)}/events`,
          {
            headers: {
              accept: 'text/event-stream',
              authorization: `Bearer ${guestToken}`,
              ...(cursor && cursor !== '0' ? { 'last-event-id': cursor } : {}),
            },
            signal,
          },
        );
      } catch {
        throw new CentralError(null, 'network', true);
      }
      if (res.status !== 200 || !res.body)
        throw new CentralError(res.status, 'stream_refused', res.status >= 500);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n?/g, '\n');
          for (let at = buffer.indexOf('\n\n'); at !== -1; at = buffer.indexOf('\n\n')) {
            const block = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            const data = block
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).replace(/^ /, ''))
              .join('\n');
            if (!data) continue;
            try {
              const frame = JSON.parse(data) as ConversationFrame;
              if (typeof frame.id === 'string' && typeof frame.type === 'string') {
                last = frame.id;
                onFrame(frame);
              }
            } catch {
              // A malformed frame is skipped; the cursor stays at the last good one.
            }
          }
        }
      } catch (error) {
        if (signal.aborted) return last;
        throw error instanceof CentralError ? error : new CentralError(null, 'network', true);
      } finally {
        reader.releaseLock();
      }
      return last;
    },
  };
}
