/**
 * pnpm e2e: smoke test of the demo storyline (INTEGRATION.md §6) against a RUNNING API with
 * DEMO_MODE=true. Uses @arbio-station/api-client exactly as the web app and voice server do.
 *
 * Env:
 *   E2E_API_URL            default http://localhost:8787
 *   E2E_ORIGIN             default http://localhost:5174 (an ALLOWED_ORIGINS entry; staff calls send it)
 *   INTAKE_WEBHOOK_SECRET  the API's webhook secret (required)
 *   E2E_CREDENTIALS_FILE   default .env.demo-credentials.json (ignored by .gitignore): the JSON the API writes at boot when
 *                          started with DEMO_MODE=true and DEMO_CREDENTIALS_FILE=<path>
 *
 * Prints PASS/FAIL per step and exits 1 on the first failure. Never prints secrets or tokens.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { totp } from '../apps/api/src/auth/totp.ts';
import {
  ApiClientError,
  createGuestClient,
  createIntakeClient,
  createStaffClient,
  type StaffClient,
  type StreamMessage,
  subscribeStream,
} from '../packages/api-client/src/index.ts';

const API = process.env.E2E_API_URL ?? 'http://localhost:8787';
const ORIGIN = process.env.E2E_ORIGIN ?? 'http://localhost:5174';
const SECRET = process.env.INTAKE_WEBHOOK_SECRET ?? '';
// Relative paths resolve against the directory `pnpm e2e` was started from (ignored: .env.*).
const CREDENTIALS_FILE = resolve(
  process.env.INIT_CWD ?? process.cwd(),
  process.env.E2E_CREDENTIALS_FILE ?? '.env.demo-credentials.json',
);

// S04 · cold shower in flat 21 (packages/tickets/src/demo/script.ts).
const S04 = {
  conversationId: '290d5833-b129-460f-a3b2-d07888a8a188',
  reservationId: 'rsv-03585cf0370c',
};

interface DemoAccount {
  readonly staffId: string;
  readonly team: string;
  readonly role: 'member' | 'lead';
  readonly senior: boolean;
  readonly email: string;
  readonly password: string;
  readonly totpSecret: string | null;
}

let failed = false;
const results: string[] = [];
const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
  try {
    const value = await fn();
    const line = `PASS  ${name}`;
    results.push(line);
    console.log(line);
    return value;
  } catch (error) {
    const detail =
      error instanceof ApiClientError
        ? `HTTP ${error.status} ${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    const line = `FAIL  ${name}  (${detail})`;
    results.push(line);
    console.log(line);
    failed = true;
    throw error;
  }
};
const assert: (cond: unknown, msg: string) => asserts cond = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

/** fetch with a per-person cookie jar and the browser Origin (the API's CSRF guard wants it). */
const cookieFetch = () => {
  const jar = new Map<string, string>();
  const doFetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('origin', ORIGIN);
    if (jar.size > 0) {
      headers.set(
        'cookie',
        [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      );
    }
    const res = await fetch(input, { ...init, headers });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair?.indexOf('=') ?? -1;
      if (!pair || i < 1) continue;
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (value === '' || /max-age=0/i.test(c)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  return doFetch;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Password + TOTP sign-in → a staff client on a 2FA-verified session. Waits out 429s. */
const signIn = async (account: DemoAccount): Promise<{ client: StaffClient; fetch: typeof fetch }> => {
  assert(account.totpSecret, `${account.staffId} has no TOTP secret`);
  const f = cookieFetch();
  const client = createStaffClient({ baseUrl: API, fetch: f });
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await client.auth.signIn(account.email, account.password);
      assert(r.twoFactorRedirect === true, 'expected a TOTP challenge');
      break;
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 429 && attempt < 3) {
        await sleep(20_000);
        continue;
      }
      throw error;
    }
  }
  await client.auth.verifyTotp(totp(account.totpSecret));
  return { client, fetch: f as typeof fetch };
};

const main = async () => {
  console.log(`e2e against ${API} (origin ${ORIGIN})`);
  assert(SECRET.length >= 32, 'INTAKE_WEBHOOK_SECRET is required (same value as the API)');

  const health = await step('GET /health answers ok with demoMode: true', async () => {
    const h = await createStaffClient({ baseUrl: API }).health();
    assert(h.status === 'ok', 'status is not ok');
    assert(h.demoMode === true, 'API is not running with DEMO_MODE=true');
    return h;
  });
  void health;

  const accounts = await step(`demo credentials from ${CREDENTIALS_FILE}`, async () => {
    const parsed = JSON.parse(await readFile(CREDENTIALS_FILE, 'utf8')) as {
      accounts: DemoAccount[];
    };
    assert(parsed.accounts.length > 0, 'no accounts');
    return parsed.accounts;
  });
  const lead = accounts.find((a) => a.role === 'lead');
  assert(lead, 'no lead account in the credentials file');

  const leadSession = await step(`lead ${lead.staffId} signs in with password + TOTP`, async () => {
    const s = await signIn(lead);
    const me = await s.client.me();
    assert(me.actor.staffId === lead.staffId, 'me() is someone else');
    return s;
  });
  const staff = leadSession.client;

  await step('POST /demo/reset (lead, 2FA)', async () => {
    const r = await staff.demo.reset();
    assert(typeof r.now === 'string', 'no demo time');
  });

  // Live updates: subscribe as the lead for the rest of the run.
  const notices: StreamMessage[] = [];
  const unsubscribe = subscribeStream({
    baseUrl: API,
    fetch: leadSession.fetch,
    onMessage: (m) => notices.push(m),
    reconnect: false,
  });
  await sleep(300);

  const guest = await step('POST /guest-links for the S04 reservation → guest token', async () => {
    const link = await staff.guestLink(S04.reservationId);
    assert(link.token.length > 20, 'no token');
    return createGuestClient({ baseUrl: API, token: link.token });
  });

  const intake = createIntakeClient({ baseUrl: API, secret: SECRET });
  const run = Date.now().toString(36);
  const caseId = await step('signed POST /intake/guest-case for S04 (cold shower, flat 21)', async () => {
    const r = await intake.guestCase({
      schemaVersion: 1,
      extractionId: `e2e-S04-${run}`,
      conversationId: S04.conversationId,
      reservationId: S04.reservationId,
      reportedAt: new Date().toISOString(),
      language: 'en',
      category: 'heating_hot_water',
      title: 'Shower ice cold and radiators cold',
      summary: 'Still no hot water; the radiators are cold too.',
      suggestedPriority: 'high',
      confidence: 0.9,
    });
    assert(r.ticketId, 'intake returned no ticketId');
    return r.ticketId;
  });

  await step(`GET /tickets/${caseId} shows the ticket with owner and next actor`, async () => {
    const t = await staff.ticket(caseId);
    assert(t.ticketId === caseId, 'wrong ticket');
    assert(typeof t.ticket.owningTeam === 'string', 'no owningTeam');
    assert(t.nextActor, 'no nextActor');
    assert(Array.isArray(t.ticket.priorityReasons), 'no priorityReasons');
  });

  const statusBefore = await guest.status();

  const incidentId = await step('POST /tickets/:id/escalate → building incident', async () => {
    const link = (await staff.escalate(caseId)) as Record<string, unknown>;
    const id = (link.incidentId ?? link.parentId ?? link.ticketId) as string | undefined;
    assert(typeof id === 'string', `no incident id in ${Object.keys(link).join(',')}`);
    const tree = await staff.ticket(caseId);
    assert(tree.parentId === id, 'case is not a child of the incident');
    const incident = await staff.ticket(id);
    assert(incident.kind === 'incident', `parent is a ${incident.kind}`);
    return id;
  });

  // Which tickets belong to this storyline, and which teams should see a card.
  const caseTree = await staff.ticket(caseId);
  const incidentTree = await staff.ticket(incidentId);
  const ids = new Set([
    caseId,
    incidentId,
    ...caseTree.children.map((c) => c.ticketId),
    ...incidentTree.children.map((c) => c.ticketId),
  ]);
  const teamOrder = [
    caseTree.nextActor?.team,
    caseTree.ticket.owningTeam,
    incidentTree.nextActor?.team,
    incidentTree.ticket.owningTeam,
    caseTree.ticket.guestOwnerTeam,
  ].filter((t): t is string => typeof t === 'string');
  const teams = [...new Set(teamOrder)];

  const found = await step('an inbox card for the right team', async () => {
    const tried: string[] = [];
    const candidates = [
      ...teams.flatMap((team) =>
        accounts
          .filter((a) => a.team === team)
          .sort((a, b) => (a.role === b.role ? 0 : a.role === 'member' ? -1 : 1)),
      ),
    ];
    for (const account of candidates) {
      if (tried.includes(account.team)) continue;
      tried.push(account.team);
      const session = account.staffId === lead.staffId ? leadSession : await signIn(account);
      const { cards } = await session.client.inbox();
      const card = cards.find((c) => ids.has(c.ticketId));
      if (card) {
        console.log(
          `      card "${card.title}" for ${card.requiredApprover.team ?? account.team} (${account.staffId})`,
        );
        return { card, session, account };
      }
    }
    throw new Error(`no card on the S04 tree in the inboxes of ${tried.join(', ')}`);
  });

  await step(`${found.account.staffId} confirms the card (POST /decisions, 2FA session)`, async () => {
    const { results: r } = await found.session.client.decide({
      cardId: found.card.id,
      outcome: 'confirm',
    });
    const first = r[0];
    assert(first?.ok, `decision refused: ${first && !first.ok ? first.error.code : 'none'}`);
  });

  await step('GET /guest/status (guest token) reflects the change', async () => {
    const after = await guest.status();
    assert(after.reservationId === S04.reservationId, 'wrong reservation');
    assert(after.tickets.length > 0, 'guest sees no ticket');
    assert(
      JSON.stringify(after.tickets) !== JSON.stringify(statusBefore.tickets),
      'guest status did not change',
    );
    const t = after.tickets[0];
    console.log(`      guest sees: ${String(t?.status)} · ${String(t?.headline)}`);
  });

  await step('SSE: at least one `event` arrived on /stream during the run', async () => {
    for (let i = 0; i < 20 && !notices.some((n) => n.event === 'event'); i++) await sleep(100);
    const events = notices.filter((n) => n.event === 'event').length;
    assert(events > 0, `no event notices (got ${notices.map((n) => n.event).join(',') || 'nothing'})`);
    console.log(`      ${events} event notices`);
  });
  unsubscribe();
};

main()
  .catch(() => {
    failed = true;
  })
  .finally(() => {
    console.log(failed ? '\ne2e: FAIL' : '\ne2e: PASS');
    process.exit(failed ? 1 : 0);
  });
