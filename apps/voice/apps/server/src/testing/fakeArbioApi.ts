/**
 * Test double of the Arbio API for the voice server's tests (a fetch function, no network).
 * Synthetic data only. It speaks the frozen contract (docs/product/CONTRACTS.md §4, §5) closely
 * enough to exercise guest-token checks, guest reads and signed intake, and it can be "killed"
 * and "revived" to test the outbox.
 */
import type { Server } from 'node:http';
import type { ConversationUpsert, FetchLike, GuestAccess, GuestGuide, GuestStay, GuestTickets } from '@arbio-station/api-client';
import { hmacSha256Hex } from '@arbio-station/api-client';

export const TEST_INTAKE_SECRET = 'test-intake-secret-0123456789abcdef-0123';
export const TEST_GRANT_SECRET = 'test-grant-secret-0123456789abcdef-012345';
export const GUEST_TOKEN = 'guest-token-synthetic-0123456789';
export const OTHER_GUEST_TOKEN = 'guest-token-synthetic-other-98765';
export const TEST_UNIT = 'unt-0123456789ab';
export const TEST_RESERVATION = 'rsv-0123456789ab';
export const DOOR_CODE = '482913';
export const WIFI_PASSWORD = 'sunny-balcony-42';

export function syntheticStay(overrides: Partial<GuestStay['unit']> = {}): GuestStay {
  return {
    reservationId: TEST_RESERVATION,
    guest: { firstName: 'Testa', language: 'en', guests: 2 },
    stay: { checkIn: '2026-11-27', checkOut: '2026-11-30', checkInTime: '15:00', checkOutTime: '11:00', nights: 3, status: 'in_house' },
    unit: {
      unitId: TEST_UNIT,
      name: 'Synthetic Loft 3',
      address: 'Beispielstraße 12, 10115 Berlin',
      city: 'Berlin',
      timeZone: 'Europe/Berlin',
      floor: '3',
      wifi: { ssid: 'SYNTH-NET', password: WIFI_PASSWORD },
      checkInSteps: ['Enter through the courtyard gate.', `The key box code is ${DOOR_CODE}.`],
      houseRules: ['No smoking.', 'Quiet hours 22:00 to 07:00.'],
      amenities: [{ name: 'Dishwasher', status: 'ok' }, { name: 'Washing machine', status: 'out_of_order' }],
      ...overrides,
    },
    contacts: [{ label: 'Emergency', phone: '112' }],
  };
}

export const syntheticGuide: GuestGuide = {
  entries: [
    { id: 'kn-heating', category: 'technical', title: 'Heating and hot water', body: 'The boiler is in the hallway cupboard. If it shows F.28, press reset once and wait two minutes.', language: 'en' },
    { id: 'kn-bins', category: 'house_rules', title: 'Rubbish and recycling', body: 'Bins are in the courtyard: yellow for packaging, blue for paper.', language: 'en' },
    { id: 'kn-keybox', category: 'arrival', title: 'Key box', body: `The key box is left of the door; code ${DOOR_CODE}.`, language: 'en' },
  ],
};

export interface FakeApiCall { method: string; path: string; headers: Record<string, string>; body: unknown }

export interface FakeArbioApi {
  fetch: FetchLike;
  calls: FakeApiCall[];
  /** Signed intake bodies that the "API" accepted, by path. */
  accepted: { path: string; body: unknown }[];
  conversations: Map<string, ConversationUpsert & { allTurns: Map<string, unknown> }>;
  /** Simulate an API outage: every request fails like a dead socket. */
  down: boolean;
  /** Make one intake path answer with this status (e.g. 422). */
  failIntake: Map<string, number>;
  revoked: Set<string>;
  tickets: GuestTickets['tickets'][number][];
  stays: Map<string, GuestStay>;
  nextTicket: number;
  /** Delay every answer (ms) to simulate a slow API. */
  delayMs: number;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function createFakeArbioApi(): FakeArbioApi {
  const state: FakeArbioApi = {
    fetch: async () => json(500, {}),
    calls: [],
    accepted: [],
    conversations: new Map(),
    down: false,
    failIntake: new Map(),
    revoked: new Set(),
    tickets: [],
    stays: new Map([[GUEST_TOKEN, syntheticStay()], [OTHER_GUEST_TOKEN, { ...syntheticStay(), reservationId: 'rsv-ba9876543210', unit: { ...syntheticStay().unit, unitId: 'unt-ba9876543210', name: 'Other Flat' } }]]),
    nextTicket: 1,
    delayMs: 0,
  };
  const intakeTokens = new Map<string, string>();

  state.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => { headers[key] = value; });
    const raw = typeof init?.body === 'string' ? init.body : '';
    const body = raw ? JSON.parse(raw) : null;
    state.calls.push({ method, path: url.pathname, headers, body });
    if (state.delayMs > 0) await new Promise(resolve => setTimeout(resolve, state.delayMs));
    if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (state.down) throw new TypeError('fetch failed');

    if (url.pathname.startsWith('/guest/')) {
      const token = (headers.authorization ?? '').replace(/^Bearer /, '');
      const stay = state.revoked.has(token) ? undefined : state.stays.get(token) ?? (intakeTokens.has(token) ? [...state.stays.values()].find(s => s.reservationId === intakeTokens.get(token)) : undefined);
      if (!stay) return json(401, { error: { code: 'UNAUTHENTICATED', message: 'invalid guest token' } });
      if (url.pathname === '/guest/stay') return json(200, stay);
      if (url.pathname === '/guest/guide') return json(200, syntheticGuide);
      if (url.pathname === '/guest/access') return json(200, { codes: [{ kind: 'smart_lock_code', label: 'Front door', code: DOOR_CODE, validFrom: '2026-11-27T14:00:00Z', validUntil: '2026-11-30T11:00:00Z' }] } satisfies GuestAccess);
      if (url.pathname === '/guest/tickets') return json(200, { reservationId: stay.reservationId, tickets: state.tickets, backupCodeReady: false } satisfies GuestTickets);
      return json(404, { error: { code: 'NOT_FOUND', message: 'no route' } });
    }

    if (url.pathname.startsWith('/intake/')) {
      const timestamp = headers['x-arbio-timestamp'] ?? '';
      const expected = `sha256=${await hmacSha256Hex(TEST_INTAKE_SECRET, `${timestamp}.${raw}`)}`;
      if (headers['x-arbio-signature'] !== expected) return json(401, { error: { code: 'UNAUTHENTICATED', message: 'bad signature' } });
      const forced = state.failIntake.get(url.pathname);
      if (forced) return json(forced, { error: { code: forced === 422 ? 'GUEST_CONFIRMATION_REQUIRED' : 'UPSTREAM_UNAVAILABLE', message: 'forced' } });
      if (url.pathname === '/intake/guest-case') {
        if (body?.guestConfirmed !== true) return json(422, { error: { code: 'GUEST_CONFIRMATION_REQUIRED', message: 'guest must confirm' } });
        const duplicate = state.accepted.find(a => a.path === url.pathname && (a.body as { extractionId: string }).extractionId === body.extractionId);
        state.accepted.push({ path: url.pathname, body });
        const ticketId = duplicate ? (duplicate as unknown as { ticketId: string }).ticketId : `T-${1000 + state.nextTicket++}`;
        (state.accepted[state.accepted.length - 1] as unknown as { ticketId: string }).ticketId = ticketId;
        return json(200, { ticketId, duplicate: Boolean(duplicate), proposalIds: [] });
      }
      if (url.pathname === '/intake/intent') {
        state.accepted.push({ path: url.pathname, body });
        return json(200, { ticketId: null, duplicate: false, proposalIds: ['prop-1'] });
      }
      if (url.pathname === '/intake/conversations') {
        state.accepted.push({ path: url.pathname, body });
        const upsert = body as ConversationUpsert;
        const existing = state.conversations.get(upsert.conversationId);
        const allTurns = existing?.allTurns ?? new Map<string, unknown>();
        for (const turn of upsert.turns) if (!allTurns.has(turn.id)) allTurns.set(turn.id, turn);
        state.conversations.set(upsert.conversationId, { ...upsert, allTurns });
        return json(200, { conversationId: upsert.conversationId, turnsStored: allTurns.size });
      }
      if (url.pathname === '/intake/guest-token') {
        const token = `reissued-${body.reservationId}-${intakeTokens.size + 1}-padding`;
        intakeTokens.set(token, body.reservationId);
        return json(200, { token, expiresAt: '2026-12-31T00:00:00Z' });
      }
    }
    return json(404, { error: { code: 'NOT_FOUND', message: 'no route' } });
  };
  return state;
}

/** Binds a server to a free port in 28000–28099 (the range this workstream may use). */
export async function listenInTestRange(server: Server): Promise<number> {
  const start = 28_000 + Math.floor(Math.random() * 100);
  for (let i = 0; i < 100; i += 1) {
    const port = 28_000 + ((start - 28_000 + i) % 100);
    const ok = await new Promise<boolean>(resolve => {
      const onError = () => { server.off('listening', onListening); resolve(false); };
      const onListening = () => { server.off('error', onError); resolve(true); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    if (ok) return port;
  }
  throw new Error('no free port in 28000-28099');
}
