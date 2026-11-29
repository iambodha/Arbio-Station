import { type ConversationStreamEvent, ConversationStreamEventSchema, ErrorTypeSchema } from '@arbio-station/contracts';
import { type AuthProblem, endAccess, getAuth, problemOf } from '../auth/session';
import { API_URL } from '../clients/api/config';
import { Http } from '../staff/api/http';
import { stream } from '../staff/api/sse';

export interface ConversationEventStreamOptions {
  readonly signal: AbortSignal;
  readonly cursor?: string | undefined;
  readonly token?: string | undefined;
  readonly retryMs?: number | undefined;
  readonly staleMs?: number | undefined;
  readonly onEvent?: ((event: ConversationStreamEvent) => void) | undefined;
  readonly onLive?: ((live: boolean) => void) | undefined;
  readonly onReconnect?: (() => void) | undefined;
}

async function authProblemFromResponse(res: Response): Promise<AuthProblem> {
  try {
    const body = (await res.clone().json()) as { type?: unknown; detail?: unknown } | null;
    const parsed = ErrorTypeSchema.safeParse(body?.type);
    return problemOf({
      type: parsed.success ? parsed.data : 'http_error',
      detail: typeof body?.detail === 'string' ? body.detail : undefined,
    });
  } catch {
    return 'invalid';
  }
}

/**
 * Fetch-based SSE over `GET /v1/conversations/:conversationId/events` so the verified guest
 * capability stays in `Authorization: Bearer <token>`, never in a URL.
 * Supports `Last-Event-ID` cursor resume, typed `ConversationStreamEvent` parsing, and frame-id
 * deduplication across reconnects.
 */
export async function* openConversationEventStream(
  conversationId: string,
  options: ConversationEventStreamOptions,
): AsyncGenerator<ConversationStreamEvent> {
  let pendingAuthProblem: AuthProblem = 'invalid';
  let usedTabAuth = false;

  const http = new Http({
    baseUrl: API_URL,
    ...(options.retryMs !== undefined ? { retryMs: options.retryMs } : {}),
    ...(options.staleMs !== undefined ? { staleMs: options.staleMs } : {}),
    fetch: async (url, init) => {
      const tabToken = getAuth().token;
      const token = options.token ?? tabToken;
      usedTabAuth = options.token === undefined || options.token === tabToken;
      if (!token) {
        pendingAuthProblem = 'missing';
        return new Response(null, { status: 401 });
      }
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${token}`);
      const res = await fetch(url, { ...init, headers, credentials: 'omit' });
      if (res.status === 401 && usedTabAuth && getAuth().token === token) {
        pendingAuthProblem = await authProblemFromResponse(res);
      }
      return res;
    },
    onSessionInvalidated: () => {
      if (usedTabAuth) endAccess(pendingAuthProblem);
    },
  });

  const events = stream(http, 'streamConversationEvents', ConversationStreamEventSchema, {
    params: { conversationId },
    ...(options.cursor ? { cursor: options.cursor } : {}),
    signal: options.signal,
    onLive: (state) => options.onLive?.(state === 'live'),
    ...(options.onReconnect ? { onReconnect: options.onReconnect } : {}),
  });

  for await (const frame of events) {
    options.onEvent?.(frame);
    yield frame;
  }
}

/** Backwards-compatible helper returning the typed conversation SSE generator. */
export function conversationEvents(
  conversationId: string,
  signal: AbortSignal,
  onLive: (live: boolean) => void = () => {},
  cursor?: string,
): AsyncGenerator<ConversationStreamEvent> {
  return openConversationEventStream(conversationId, {
    signal,
    onLive,
    ...(cursor ? { cursor } : {}),
  });
}
