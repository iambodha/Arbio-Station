/**
 * TEST DOUBLE ONLY (never imported by product code): an in-memory fetch that answers the API
 * routes a test registers, records every call, and serves a controllable `/api/stream`.
 */
import type { StreamNotice, TicketDetail, TicketRow } from '@arbio-station/api-client';

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  readonly headers: Headers;
}

type Reply = { status?: number; body?: unknown } | Response;
type Handler = (call: Call) => Reply | Promise<Reply>;

export const json = (body: unknown, status = 200): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const apiError = (status: number, code: string, message = code, issues?: unknown): Response =>
  json({ error: { code, message, ...(issues ? { issues } : {}) } }, status);

export function fakeApi() {
  const routes: { method: string; pattern: RegExp; handler: Handler }[] = [];
  const calls: Call[] = [];
  const enc = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  let streamOpened: () => void = () => undefined;
  let opened = new Promise<void>((r) => {
    streamOpened = r;
  });

  const on = (method: string, path: string | RegExp, handler: Handler | Reply) => {
    const pattern = typeof path === 'string' ? new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:[a-zA-Z]+/g, '[^/]+')}$`) : path;
    routes.unshift({ method, pattern, handler: typeof handler === 'function' ? handler : () => handler });
  };

  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://ops.test');
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname.replace(/^\/api/, '');
    let body: unknown = init.body;
    if (typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: Call = { method, path, query: url.searchParams, body, headers: new Headers(init.headers) };
    calls.push(call);
    if (path === '/stream' && url.pathname.startsWith('/api')) {
      const rs = new ReadableStream<Uint8Array>({
        start(c) {
          stream = c;
          c.enqueue(enc.encode(`event: ready\ndata: {"at":"2026-11-28T09:00:00Z"}\n\n`));
          streamOpened();
        },
        cancel() {
          stream = null;
        },
      });
      init.signal?.addEventListener('abort', () => {
        try {
          stream?.error(new DOMException('aborted', 'AbortError'));
        } catch {
          // already closed
        }
        stream = null;
      });
      return new Response(rs, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    const route = routes.find((r) => r.method === method && r.pattern.test(url.pathname.startsWith('/api') ? path : url.pathname));
    if (!route) return apiError(404, 'NOT_FOUND', `no fake for ${method} ${url.pathname}`);
    const r = await route.handler(call);
    if (r instanceof Response) return r;
    return json(r.body ?? {}, r.status ?? 200);
  };

  return {
    fetch: fetch as typeof globalThis.fetch,
    on,
    calls,
    /** Calls to one method + path (without /api). */
    called: (method: string, path: string | RegExp) => calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path))),
    streamOpen: () => opened,
    /** Push one SSE notice to the open stream. */
    notice(n: Partial<StreamNotice> & { type: string }, id = `${n.streamId ?? 's'}:${n.seq ?? 1}`) {
      const full: StreamNotice = { streamId: 's', seq: 1, occurredAt: '2026-11-28T09:00:00Z', resource: 'ticket', ticketId: null, conversationId: null, ...n };
      stream?.enqueue(enc.encode(`id: ${id}\nevent: event\ndata: ${JSON.stringify(full)}\n\n`));
    },
    reset() {
      stream?.enqueue(enc.encode(`event: reset\ndata: {"at":"2026-11-28T09:00:00Z"}\n\n`));
    },
    resetStreamPromise() {
      opened = new Promise<void>((r) => {
        streamOpened = r;
      });
    },
  };
}

export type FakeApi = ReturnType<typeof fakeApi>;

// ---- builders --------------------------------------------------------------------------------

export const ME = { actor: { source: 'staff', staffId: 'stf-anna', team: 'guest_comm_de_at', roles: ['lead'], name: 'Anna Berg', email: 'anna@arbio.test' } };

export const row = (o: Partial<TicketRow> = {}): TicketRow => ({
  ticketId: 'cas-000000000001',
  kind: 'case',
  title: 'No hot water',
  category: 'heating_hot_water',
  status: 'open',
  priority: 'high',
  priorityReasons: ['Guest in the flat'],
  owningTeam: 'guest_comm_de_at',
  assignee: null,
  nextActor: { kind: 'team', id: 'guest_comm_de_at', team: 'guest_comm_de_at', reason: 'Contact the guest', dueAt: null, ticketId: 'cas-000000000001' },
  dueAt: null,
  overdue: false,
  unitId: 'unit-1',
  unitName: 'Mitte 4B',
  buildingId: 'bld-1',
  reservationId: 'rsv-1',
  guestName: 'Lena Kraus',
  channel: 'guest_app',
  openChildren: 0,
  pendingDecisions: 0,
  createdAt: '2026-11-28T08:00:00Z',
  updatedAt: '2026-11-28T08:30:00Z',
  ...o,
});

export const VIEW_COUNTS = { all: 2, mine: 0, my_team: 2, urgent: 0, waiting_on_guest: 0, overdue: 0 };

export const list = (rows: TicketRow[], nextCursor: string | null = null, total = rows.length) => ({
  data: rows,
  meta: { nextCursor, total, viewCounts: { ...VIEW_COUNTS, all: total } },
});

export const detail = (o: Partial<TicketDetail> = {}, r: Partial<TicketRow> = {}): TicketDetail => ({
  row: row(r),
  summary: 'The guest reports no hot water since this morning.',
  parentId: null,
  children: [],
  actions: [],
  decisions: [],
  evidence: [],
  timeline: [
    { id: 's:1', at: '2026-11-28T08:00:00Z', kind: 'created', eventType: 'CaseOpened', label: 'Case opened from the guest app', detail: null, actor: { type: 'guest', id: 'rsv-1', name: 'Lena' }, subticketId: null },
    { id: 's:2', at: '2026-11-28T08:10:00Z', kind: 'status', eventType: 'StatusChanged', label: 'Status changed from Open to In progress', detail: null, actor: { type: 'staff', id: 'stf-anna', name: 'Anna Berg' }, subticketId: null },
  ],
  conversations: [],
  attachments: [],
  guests: [
    { reservationId: 'rsv-1', bookingRef: 'HMX123', guestName: 'Lena Kraus', language: 'de', checkIn: '2026-11-27', checkOut: '2026-11-30', unitId: 'unit-1', unitName: 'Mitte 4B', buildingId: 'bld-1', email: 'lena@example.test', phone: null },
  ],
  allowedStatuses: ['in_progress', 'waiting_on_guest', 'closed'],
  allowedCommands: ['claim', 'handover', 'escalate', 'note', 'status', 'close'],
  ...o,
});

export const DIRECTORY = {
  staff: [
    { staffId: 'stf-anna', name: 'Anna Berg', email: 'anna@arbio.test', team: 'guest_comm_de_at', roles: ['lead'] },
    { staffId: 'stf-max', name: 'Max Roth', email: 'max@arbio.test', team: 'property_management_de', roles: [] },
  ],
  teams: [
    { teamId: 'guest_comm_de_at', name: 'Guest Communication DE/AT' },
    { teamId: 'property_management_de', name: 'Property Management DE' },
  ],
};

/** Routes every signed-in screen needs. */
export function signedIn(api: FakeApi) {
  api.on('GET', '/me', { body: ME });
  api.on('GET', '/staff/directory', { body: DIRECTORY });
  api.on('GET', '/buildings', { body: { buildings: [] } });
}
