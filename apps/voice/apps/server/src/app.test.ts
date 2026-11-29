import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { GuestSessionCreated, OperatorAccess, ServerEvent, SessionCreated, SessionSnapshot } from '@arbio-station/voice-protocol';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeProviders, pcmBase64, wifiSource, type FakeProviders } from '../../../packages/core/src/testing/fakes';
import { createArbioStationServer, type ArbioStationServer } from './app';
import { createArbioApi } from './arbio/api';
import { capabilitiesFrom, GRADIUM_S2S_MODEL, loadServerConfig, providerConfigFrom } from './config';
import { signGrant } from './grants';
import { createVoiceServices } from './services';
import { createFakeArbioApi, GUEST_TOKEN, listenInTestRange, OTHER_GUEST_TOKEN, TEST_GRANT_SECRET, TEST_INTAKE_SECRET, TEST_UNIT } from './testing/fakeArbioApi';

const ORIGIN = 'http://localhost:4000';
const RANGE_HOSTS = Array.from({ length: 100 }, (_, i) => `127.0.0.1:${28_000 + i}`);
const running: ArbioStationServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const app of running.splice(0)) await app.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const grantFor = (sessionId: string, claims: Record<string, unknown> = {}, secret = TEST_GRANT_SECRET): string =>
  signGrant({ sub: 'stf-anna', name: 'Anna Ops', sid: sessionId, cid: sessionId, aud: 'voice-operator', exp: Math.floor(Date.now() / 1000) + 600, ...claims }, secret);

async function start(caps: Parameters<typeof createFakeProviders>[0] = {}, options: { grantSecret?: string | null } = {}) {
  const providers = createFakeProviders(caps);
  const fakeApi = createFakeArbioApi();
  const outboxDir = mkdtempSync(joinPath(tmpdir(), 'voice-app-outbox-'));
  dirs.push(outboxDir);
  const services = createVoiceServices({
    api: createArbioApi({ baseUrl: 'http://arbio-api.test', intakeSecret: TEST_INTAKE_SECRET, fetch: fakeApi.fetch }),
    outboxDir,
    ...(options.grantSecret === null ? {} : { grantSecret: options.grantSecret ?? TEST_GRANT_SECRET }),
    conversationDebounceMs: 20,
    transcriptWaitMs: 50
  });
  const controller = new SessionController({ providers, context: services.context, persistence: new MemoryPersistence(), unitId: 'unassigned', webOrigin: ORIGIN });
  services.attach(controller);
  const app = createArbioStationServer({ controller, services, allowedOrigins: [ORIGIN], allowedHosts: RANGE_HOSTS, authTimeoutMs: 300 });
  running.push(app);
  const port = await listenInTestRange(app.server);
  const base = `http://127.0.0.1:${port}`;
  const api = (path: string, init: RequestInit & { token?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    return fetch(`${base}${path}`, { ...init, headers });
  };
  const json = { 'content-type': 'application/json', origin: ORIGIN };
  const createGuest = async (body: object = {}, guestToken = GUEST_TOKEN): Promise<GuestSessionCreated> => {
    const res = await api('/api/sessions', { method: 'POST', headers: json, body: JSON.stringify({ guestToken, ...body }) });
    expect(res.status).toBe(201);
    return res.json() as Promise<GuestSessionCreated>;
  };
  const join = async (sessionId: string): Promise<OperatorAccess> => {
    const res = await api(`/api/sessions/${sessionId}/operator`, { method: 'POST', headers: json, body: JSON.stringify({ grant: grantFor(sessionId) }) });
    expect(res.status).toBe(200);
    return res.json() as Promise<OperatorAccess>;
  };
  /** A guest session plus the staff tokens a join grant gives (the shape older tests use). */
  const create = async (body: object = {}): Promise<SessionCreated> => {
    const guest = await createGuest(body);
    const staff = await join(guest.session.id);
    return {
      session: guest.session,
      tokens: { guest: guest.tokens.guest, human: staff.humanToken, operator: staff.operatorToken },
      links: { guest: guest.links.guest, human: '', operator: '' }
    };
  };
  return { providers, controller, services, fakeApi, port, base, api, create, createGuest, join, json };
}

class Client {
  readonly events: ServerEvent[] = [];
  /** Received wire bytes per event (same index as `events`), measured on the raw frame. */
  readonly wireBytes: number[] = [];
  closeCode: number | null = null;
  readonly ws: WebSocket;
  private readonly opened: Promise<void>;
  constructor(port: number, sessionId: string, options: { origin?: string; path?: string } = {}) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${options.path ?? `/api/sessions/${sessionId}/socket`}`, { headers: options.origin ? { origin: options.origin } : {} });
    this.ws.on('message', data => {
      const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      this.wireBytes.push(raw.byteLength);
      this.events.push(JSON.parse(raw.toString('utf8')) as ServerEvent);
    });
    this.ws.on('close', code => { this.closeCode = code; });
    this.opened = new Promise((resolve, reject) => { this.ws.once('open', () => resolve()); this.ws.once('error', reject); this.ws.once('unexpected-response', (_req, res) => reject(new Error(`status ${res.statusCode}`))); });
  }
  open(): Promise<void> { return this.opened; }
  send(command: unknown): void { this.ws.send(JSON.stringify(command)); }
  async waitFor<T extends ServerEvent['type']>(type: T, predicate: (e: Extract<ServerEvent, { type: T }>) => boolean = () => true, ms = 2000): Promise<Extract<ServerEvent, { type: T }>> {
    const started = Date.now();
    while (Date.now() - started < ms) {
      const found = this.events.find(e => e.type === type && predicate(e as Extract<ServerEvent, { type: T }>));
      if (found) return found as Extract<ServerEvent, { type: T }>;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for ${type}`);
  }
  async waitClosed(ms = 2000): Promise<number> {
    const started = Date.now();
    while (this.closeCode === null && Date.now() - started < ms) await new Promise(resolve => setTimeout(resolve, 10));
    return this.closeCode ?? -1;
  }
  close(): void { this.ws.close(); }
}

async function connect(port: number, sessionId: string, token: string): Promise<Client> {
  const client = new Client(port, sessionId, { origin: ORIGIN });
  await client.open();
  client.send({ type: 'authenticate', token });
  await client.waitFor('snapshot');
  return client;
}

const settle = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));

describe('HTTP API', () => {
  it('reports health with configured state, not live success', async () => {
    const { api } = await start({ voice: false });
    const res = await api('/api/health');
    const body = await res.json() as { ok: boolean; providers: { configured: boolean; state: string }[] };
    expect(body.ok).toBe(true);
    expect(body.providers.find(p => !p.configured)?.state).toBe('unconfigured');
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('requires a guest token, checks it with the API and takes reservation and unit from the API', async () => {
    const { api, json, createGuest, fakeApi, controller } = await start();
    const post = (body: unknown) => api('/api/sessions', { method: 'POST', headers: json, body: JSON.stringify(body) });
    expect((await post({ language: 'en' })).status).toBe(401);
    expect((await post({ guestToken: 'not-a-known-guest-token-xxxx' })).status).toBe(401);
    fakeApi.revoked.add(GUEST_TOKEN);
    expect((await post({ guestToken: GUEST_TOKEN })).status).toBe(401);
    fakeApi.revoked.clear();
    const created = await createGuest({ language: 'it' });
    expect(Object.keys(created.tokens)).toEqual(['guest']);
    expect(Object.keys(created.links)).toEqual(['guest']);
    expect(created.verification).toBe('verified');
    expect(created.tokens.guest).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.session).toMatchObject({ language: 'it', unitId: TEST_UNIT, reservationId: 'rsv-0123456789ab', mode: 'ai' });
    const record = controller.store.get(created.session.id)!;
    expect(record).toMatchObject({ verification: 'guest_token', timeZone: 'Europe/Berlin', unitId: TEST_UNIT });
    expect(fakeApi.calls.some(call => call.path === '/guest/stay' && call.headers.authorization === `Bearer ${GUEST_TOKEN}`)).toBe(true);
    // The guest token never comes back, in the body or the snapshot.
    expect(JSON.stringify(created)).not.toContain(GUEST_TOKEN);
  });

  it('refuses a unit the token does not cover, and answers 503 when the API is unreachable', async () => {
    const { api, json, fakeApi } = await start();
    const post = (body: unknown) => api('/api/sessions', { method: 'POST', headers: json, body: JSON.stringify(body) });
    expect((await post({ guestToken: GUEST_TOKEN, unitId: 'unt-ffffffffffff' })).status).toBe(400);
    fakeApi.down = true;
    const res = await post({ guestToken: GUEST_TOKEN });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'upstream_unavailable' });
  });

  it('gives staff operator and human tokens for one session only, from a valid grant only', async () => {
    const { api, json, createGuest, join } = await start();
    const a = await createGuest();
    const b = await createGuest({}, OTHER_GUEST_TOKEN);
    const post = (id: string, grant: string) => api(`/api/sessions/${id}/operator`, { method: 'POST', headers: json, body: JSON.stringify({ grant }) });
    expect((await post(a.session.id, grantFor(b.session.id))).status).toBe(401);
    expect((await post(a.session.id, grantFor(a.session.id, { aud: 'someone-else' }))).status).toBe(401);
    expect((await post(a.session.id, grantFor(a.session.id, { exp: Math.floor(Date.now() / 1000) - 5 }))).status).toBe(401);
    expect((await post(a.session.id, grantFor(a.session.id, {}, 'wrong-secret-wrong-secret-wrong-secret!!'))).status).toBe(401);
    expect((await post(a.session.id, `${grantFor(a.session.id).slice(0, -3)}abc`)).status).toBe(401);
    const access = await join(a.session.id);
    expect(access.operatorToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(access.humanToken).not.toBe(access.operatorToken);
    expect(Date.parse(access.expiresAt)).toBeGreaterThan(Date.now());
    // Valid for THIS session only: no "try every session" lookup exists.
    expect((await api(`/api/sessions/${a.session.id}/guidance`, { token: access.operatorToken })).status).toBe(200);
    expect((await api(`/api/sessions/${b.session.id}/guidance`, { token: access.operatorToken })).status).toBe(401);
    expect((await api(`/api/sessions/${a.session.id}/mode`, { method: 'POST', token: access.humanToken, headers: json, body: '{"mode":"direct"}' })).status).toBe(403);
    expect((await api(`/api/sessions/${a.session.id}/mode`, { method: 'POST', token: access.operatorToken, headers: json, body: '{"mode":"direct"}' })).status).toBe(200);
    expect((await api(`/api/sessions/${a.session.id}/mode`, { method: 'POST', token: access.operatorToken, headers: json, body: '{"mode":"ai"}' })).status).toBe(200);
    // Old routes that handed out tokens or tickets are gone.
    for (const path of ['/api/tickets', '/api/units', '/api/cases', '/api/kb-drafts', '/api/situations']) {
      expect((await api(path, { token: access.operatorToken })).status, path).toBe(404);
    }
  });

  it('refuses staff joins when no grant secret is configured', async () => {
    const { api, json, createGuest } = await start({}, { grantSecret: null });
    const { session } = await createGuest();
    const res = await api(`/api/sessions/${session.id}/operator`, { method: 'POST', headers: json, body: JSON.stringify({ grant: grantFor(session.id) }) });
    expect(res.status).toBe(503);
  });

  it('guards creation by exact origin, schema and size', async () => {
    const { api } = await start();
    const post = (body: string, origin = ORIGIN) => api('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body });
    expect((await post(JSON.stringify({ guestToken: GUEST_TOKEN }), 'http://evil.example')).status).toBe(403);
    expect((await post(JSON.stringify({ guestToken: GUEST_TOKEN, language: 'xx' }))).status).toBe(400);
    expect((await post(JSON.stringify({ guestToken: GUEST_TOKEN, role: 'operator' }))).status).toBe(400);
    expect((await post(JSON.stringify({ guestToken: GUEST_TOKEN, reservationId: 'rsv-ffffffffffff' }))).status).toBe(400);
    expect((await post(JSON.stringify({ pad: 'x'.repeat(40_000) }))).status).toBe(413);
    expect((await post('{bad')).status).toBe(400);
  });

  it('falls back honestly when Vonage is requested but unconfigured', async () => {
    const { create, api } = await start();
    const created = await create({ transport: 'vonage' });
    expect(created.session.transport).toBe('local');
    const operator = await (await api(`/api/sessions/${created.session.id}`, { token: created.tokens.operator })).json() as SessionSnapshot;
    expect(operator.transcript.some(i => i.kind === 'notice' && /Vonage requested but not configured/.test(i.text))).toBe(true);
    const guest = await (await api(`/api/sessions/${created.session.id}`, { token: created.tokens.guest })).json() as SessionSnapshot;
    expect(guest.transcript.some(i => i.kind === 'notice')).toBe(false);
  });

  it('authenticates only by bearer header and per session', async () => {
    const { create, api } = await start();
    const a = await create();
    const b = await create();
    const id = a.session.id;
    expect((await api(`/api/sessions/${id}`)).status).toBe(401);
    expect((await api(`/api/sessions/${id}?token=${a.tokens.operator}`)).status).toBe(401);
    expect((await api(`/api/sessions/${id}`, { token: b.tokens.operator })).status).toBe(401);
    expect((await api(`/api/sessions/${id}`, { headers: { authorization: `Token ${a.tokens.guest}` } })).status).toBe(401);
    expect((await api(`/api/sessions/not..valid`, { token: a.tokens.guest })).status).toBe(401);
    const snapshot = await (await api(`/api/sessions/${id}`, { token: a.tokens.guest })).json() as SessionSnapshot;
    expect(snapshot.id).toBe(id);
    expect(JSON.stringify(snapshot)).not.toMatch(/guidance/i);
  });

  it('enforces role permissions on private and mutating endpoints', async () => {
    const { create, api } = await start();
    const { session, tokens } = await create();
    const id = session.id;
    const json = { 'content-type': 'application/json', origin: ORIGIN };
    for (const [path, method] of [['guidance', 'GET'], ['export', 'GET'], ['trace', 'GET'], ['mode', 'POST']] as const) {
      const res = await api(`/api/sessions/${id}/${path}`, { method, token: tokens.guest, headers: json, ...(method === 'POST' ? { body: '{"mode":"direct"}' } : {}) });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect((await api(`/api/sessions/${id}/mode`, { method: 'POST', token: tokens.human, headers: json, body: '{"mode":"direct"}' })).status).toBe(403);
    expect((await api(`/api/sessions/${id}/guidance`, { token: tokens.human })).status).toBe(200);
    expect((await api(`/api/sessions/${id}/export`, { token: tokens.human })).status).toBe(200);
    const res = await api(`/api/sessions/${id}/mode`, { method: 'POST', token: tokens.operator, headers: json, body: '{"mode":"translated"}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: 'translated', modeEpoch: 1 });
    expect((await api(`/api/sessions/${id}/mode`, { method: 'POST', token: tokens.operator, headers: json, body: '{"mode":"translated","modeEpoch":9}' })).status).toBe(400);
  });

  it('exports complete evidence without capability tokens', async () => {
    const { create, api } = await start({ transcription: false });
    const { session, tokens } = await create();
    const res = await api(`/api/sessions/${session.id}/export`, { token: tokens.operator });
    const text = await res.text();
    for (const token of Object.values(tokens)) expect(text).not.toContain(token);
    expect(text).not.toMatch(/tokenHash/);
    const body = JSON.parse(text);
    expect(body.format).toBe('arbio-station.session-export');
    expect(body.coverage.complete).toBe(false);
    expect(body.providers.configured.transcription).toBe(false);
  });

  it('ends a session for any role, then rejects further mutation', async () => {
    const { create, api } = await start();
    const { session, tokens } = await create();
    const ended = await api(`/api/sessions/${session.id}/end`, { method: 'POST', token: tokens.guest });
    expect(await ended.json()).toMatchObject({ status: 'ended' });
    const res = await api(`/api/sessions/${session.id}/mode`, { method: 'POST', token: tokens.operator, headers: { 'content-type': 'application/json' }, body: '{"mode":"direct"}' });
    expect(res.status).toBe(409);
  });

  it('rejects unexpected Host headers (DNS rebinding)', async () => {
    const { port } = await start();
    const http = await import('node:http');
    const status = await new Promise<number>(resolve => {
      http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
    });
    expect(status).toBe(421);
  });
});

describe('WebSocket protocol', () => {
  it('requires authentication as first message within the timeout', async () => {
    const { create, port } = await start();
    const { session } = await create();
    const idle = new Client(port, session.id, { origin: ORIGIN });
    await idle.open();
    expect(await idle.waitClosed()).toBe(4401);
    const wrongFirst = new Client(port, session.id, { origin: ORIGIN });
    await wrongFirst.open();
    wrongFirst.send({ type: 'mode', mode: 'direct' });
    expect(await wrongFirst.waitClosed()).toBe(4400);
    const claimedRole = new Client(port, session.id, { origin: ORIGIN });
    await claimedRole.open();
    claimedRole.send({ type: 'authenticate', token: 'x'.repeat(43), role: 'operator' });
    expect(await claimedRole.waitClosed()).toBe(4400);
    const badToken = new Client(port, session.id, { origin: ORIGIN });
    await badToken.open();
    badToken.send({ type: 'authenticate', token: 'A'.repeat(43) });
    expect(await badToken.waitClosed()).toBe(4401);
  });

  it('refuses tokens in URLs, unknown paths and foreign origins', async () => {
    const { create, port } = await start();
    const { session, tokens } = await create();
    await expect(new Client(port, session.id, { origin: ORIGIN, path: `/api/sessions/${session.id}/socket?token=${tokens.guest}` }).open()).rejects.toThrow('status 400');
    await expect(new Client(port, session.id, { origin: ORIGIN, path: '/api/other' }).open()).rejects.toThrow('status 404');
    await expect(new Client(port, session.id, { origin: 'http://evil.example' }).open()).rejects.toThrow('status 403');
  });

  it('derives role from the token, filters private guidance and enforces operator-only mode', async () => {
    const { create, port, providers } = await start();
    providers.supervisorResult = { action: 'answer', text: 'Wi-Fi is DUMMY-NET', sourceIds: [wifiSource.id], uncertainties: [] };
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    const operator = await connect(port, session.id, tokens.operator);
    expect(guest.events[0]).toEqual({ type: 'ready', role: 'guest', room: { provider: 'local' } });
    expect(operator.events[0]).toMatchObject({ type: 'ready', role: 'operator' });
    guest.send({ type: 'mode', mode: 'direct' });
    expect((await guest.waitFor('error', e => e.code === 'forbidden')).code).toBe('forbidden');
    guest.send({ type: 'text', text: 'what is the wifi?', language: 'en' });
    await operator.waitFor('guidance');
    await settle();
    expect(guest.events.some(e => e.type === 'guidance')).toBe(false);
    const guestSnap = guest.events.filter(e => e.type === 'snapshot').at(-1) as { session: SessionSnapshot };
    expect(guestSnap.session.participants.map(p => p.role)).toEqual(['guest']);
    operator.send({ type: 'mode', mode: 'direct' });
    await guest.waitFor('snapshot', e => e.session.mode === 'direct' && e.session.modeEpoch === 1);
    await guest.waitFor('stopped', e => e.modeEpoch === 1);
  });

  it('issues per-role Vonage room credentials only over the authenticated socket, never into exports', async () => {
    const { create, port, api } = await start({ vonage: true });
    const { session, tokens } = await create({ transport: 'vonage' });
    expect(session.transport).toBe('vonage');
    const human = await connect(port, session.id, tokens.human);
    expect(human.events[0]).toEqual({ type: 'ready', role: 'human', room: { provider: 'vonage', sessionId: 'vonage-dummy-session', token: 'dummy-room-token-human', applicationId: 'dummy-app-id' } });
    const exported = await (await api(`/api/sessions/${session.id}/export`, { token: tokens.operator })).text();
    expect(exported).not.toContain('dummy-room-token');
  });

  it('survives a session purged while a room credential is being issued', async () => {
    const { create, port, providers, controller } = await start({ vonage: true });
    const { session, tokens } = await create({ transport: 'vonage' });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      providers.createRoomToken = async () => { controller.store.purge(session.id); throw new Error('dummy token failure'); };
      const client = new Client(port, session.id, { origin: ORIGIN });
      await client.open();
      client.send({ type: 'authenticate', token: tokens.guest });
      expect(await client.waitClosed()).toBe(4410);
      expect(client.events.some(e => e.type === 'ready')).toBe(false);
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('delivers a participant’s stop only to that participant (and operators)', async () => {
    const { create, port } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    const human = await connect(port, session.id, tokens.human);
    const operator = await connect(port, session.id, tokens.operator);
    human.send({ type: 'stop' });
    await human.waitFor('stopped');
    await operator.waitFor('stopped');
    await settle();
    expect(guest.events.some(e => e.type === 'stopped')).toBe(false);
    guest.send({ type: 'stop' });
    await guest.waitFor('stopped');
  });

  it('refuses same-language translated mode with a clear operator error', async () => {
    const { create, api, port } = await start();
    const { session, tokens } = await create({ language: 'de', humanLanguage: 'de' });
    const res = await api(`/api/sessions/${session.id}/mode`, { method: 'POST', token: tokens.operator, headers: { 'content-type': 'application/json', origin: ORIGIN }, body: '{"mode":"translated"}' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'same_language' });
    const operator = await connect(port, session.id, tokens.operator);
    operator.send({ type: 'mode', mode: 'translated' });
    const error = await operator.waitFor('error', e => e.code === 'same_language');
    expect(error.message).toMatch(/direct mode/);
  });

  it('paces large partial-caption snapshots without delaying lifecycle changes or losing state', async () => {
    const { create, port, providers, controller } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    const operator = await connect(port, session.id, tokens.operator);
    await controller.runtime(session.id).settled();
    // ~320 KB guest-visible history makes every full snapshot expensive.
    for (let i = 0; i < 40; i += 1) {
      controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: `${i} ${'x'.repeat(7_990)}`, sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'fake', modeEpoch: 0, final: true });
    }
    await settle(150);
    const voice = (providers as FakeProviders).open('voice')[0]!;
    const before = guest.events.filter(e => e.type === 'snapshot').length;
    let text = 'The';
    voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'en', text, sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: false });
    for (let i = 0; i < 15; i += 1) {
      await settle(20);
      text += ` w${i}`;
      voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'en', text, sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: false });
    }
    // Unpaced this would have been ~8 full snapshots in 300 ms; paced it is at most one.
    expect(guest.events.filter(e => e.type === 'snapshot').length - before).toBeLessThanOrEqual(1);
    // A lifecycle change jumps the queue, and the snapshot it produces is complete and current.
    const started = Date.now();
    operator.send({ type: 'mode', mode: 'direct' });
    const changed = await guest.waitFor('snapshot', e => e.session.mode === 'direct', 1_000);
    expect(Date.now() - started).toBeLessThan(500);
    expect(changed.session.transcript.some(i => i.text === text)).toBe(true);
  });

  it('holds the snapshot byte budget for oversize snapshots instead of capping the delay at one second', async () => {
    const { create, port, providers, controller } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    await controller.runtime(session.id).settled();
    // Non-ASCII history: '€' is 1 UTF-16 code unit but 3 UTF-8 wire bytes. ~840 KB on the wire per
    // full snapshot (~3.2 s of budget at 256 KB/s), but only ~285 K code units (~1.1 s if mis-measured).
    for (let i = 0; i < 35; i += 1) {
      controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: `${i} ${'€'.repeat(7_990)}`, sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'fake', modeEpoch: 0, final: true });
    }
    const big = await guest.waitFor('snapshot', e => e.session.transcript.length >= 35, 2_000);
    const size = guest.wireBytes[guest.events.indexOf(big)]!;
    expect(size).toBeGreaterThan(820_000);
    expect(JSON.stringify(big).length).toBeLessThan(300_000);
    const voice = (providers as FakeProviders).open('voice')[0]!;
    const windowStart = Date.now();
    const seen = guest.events.length;
    let text = 'Streaming';
    while (Date.now() - windowStart < 2_200) {
      text += ' w';
      voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'en', text, sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: false });
      await settle(50);
    }
    const elapsed = (Date.now() - windowStart) / 1000;
    const bytes = guest.events.reduce((sum, e, index) => index >= seen && e.type === 'snapshot' ? sum + guest.wireBytes[index]! : sum, 0);
    // A 1 s cap, or UTF-16 accounting, would deliver at least one more ~840 KB snapshot here.
    expect(bytes).toBeLessThanOrEqual(256 * 1024 * elapsed);
    // Paced, not lost: the latest complete state still arrives.
    const latest = await guest.waitFor('snapshot', e => e.session.transcript.some(i => i.text === text), 4_000);
    expect(latest.session.transcript.length).toBeGreaterThanOrEqual(35);
  }, 15_000);

  it('charges connect-time snapshots to the byte budget so reconnect churn cannot bypass it', async () => {
    const { create, port, controller } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    await controller.runtime(session.id).settled();
    // ~840 KB (UTF-8) per full snapshot, ~3.2 s of budget each.
    for (let i = 0; i < 35; i += 1) {
      controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: `${i} ${'€'.repeat(7_990)}`, sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'fake', modeEpoch: 0, final: true });
    }
    await guest.waitFor('snapshot', e => e.session.transcript.length >= 35, 2_000);
    const operatorConnect = async () => {
      const client = new Client(port, session.id, { origin: ORIGIN });
      await client.open();
      client.send({ type: 'authenticate', token: tokens.operator });
      await client.waitFor('ready');
      await settle(150);
      return client;
    };
    // First load stays immediate while within the budget allowance...
    const first = await operatorConnect();
    expect(first.events.some(e => e.type === 'snapshot')).toBe(true);
    first.close();
    // ...but repeated reconnects are charged: the next sockets are not handed fresh ~840 KB copies.
    const direct: boolean[] = [];
    for (let i = 0; i < 2; i += 1) {
      const churn = await operatorConnect();
      direct.push(churn.events.some(e => e.type === 'snapshot'));
      churn.close();
    }
    expect(direct).toEqual([false, false]);
    // A deferred socket is still served: it receives the next paced, complete snapshot.
    const deferred = await operatorConnect();
    expect(deferred.events.some(e => e.type === 'snapshot')).toBe(false);
    const late = await deferred.waitFor('snapshot', () => true, 9_000);
    expect(late.session.transcript.length).toBeGreaterThanOrEqual(35);
    expect(late.session.status).toBe('active');
  }, 20_000);

  it('flushes a screen-card replacement at the card cap as a lifecycle change', async () => {
    const { create, port, controller } = await start();
    const { session, tokens } = await create();
    const operator = await connect(port, session.id, tokens.operator);
    await controller.runtime(session.id).settled();
    const card = (n: number) => ({ id: `card-${n}`, kind: 'notification' as const, title: `Dummy card ${n}`, body: 'Dummy body', sourceIds: [] });
    for (let i = 0; i < 50; i += 1) controller.store.addCard(session.id, card(i));
    // Large history makes ordinary snapshots wait (~1.25 s) behind the byte budget.
    for (let i = 0; i < 40; i += 1) {
      controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: `${i} ${'x'.repeat(7_990)}`, sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'fake', modeEpoch: 0, final: true });
    }
    await operator.waitFor('snapshot', e => e.session.cards.length === 50 && e.session.transcript.length >= 40, 2_000);
    // A paced (non-lifecycle) update is pending; then the 51st card replaces the oldest.
    controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Dummy follow-up', sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'fake', modeEpoch: 0, final: true });
    await settle(20);
    const started = Date.now();
    controller.store.addCard(session.id, card(50));
    expect(controller.store.get(session.id)!.cards).toHaveLength(50);
    const replaced = await operator.waitFor('snapshot', e => e.session.cards.some(c => c.id === 'card-50'), 1_000);
    expect(Date.now() - started).toBeLessThan(500);
    expect(replaced.session.cards).toHaveLength(50);
    expect(replaced.session.cards.some(c => c.id === 'card-0')).toBe(false);
  });

  it('rate-limits typed text over the socket', async () => {
    const { create, port } = await start({ supervisor: false });
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    for (let i = 0; i < 12; i += 1) guest.send({ type: 'text', text: `hello ${i}`, language: 'en' });
    await guest.waitFor('error', e => e.code === 'rate_limited');
  });

  it('relays WebRTC signals only between guest and human', async () => {
    const { create, port } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    const human = await connect(port, session.id, tokens.human);
    const operator = await connect(port, session.id, tokens.operator);
    guest.send({ type: 'signal', target: 'human', data: { sdp: 'dummy-offer' } });
    expect(await human.waitFor('signal')).toEqual({ type: 'signal', from: 'guest', data: { sdp: 'dummy-offer' } });
    guest.send({ type: 'signal', target: 'guest', data: {} });
    await guest.waitFor('error', e => e.code === 'forbidden');
    operator.send({ type: 'signal', target: 'guest', data: {} });
    await operator.waitFor('error', e => e.code === 'forbidden');
    guest.send({ type: 'signal', target: 'human', data: { big: 'x'.repeat(70_000) } });
    await guest.waitFor('error', e => e.code === 'invalid_command');
    await settle();
    expect(operator.events.some(e => e.type === 'signal')).toBe(false);
    expect(guest.events.some(e => e.type === 'signal')).toBe(false);
  });

  it('routes generated audio only to its recipient and validates playback claims', async () => {
    const { create, port, providers, controller } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    const human = await connect(port, session.id, tokens.human);
    const operator = await connect(port, session.id, tokens.operator);
    await controller.runtime(session.id).settled();
    const voice = (providers as FakeProviders).open('voice')[0]!;
    voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Hello', sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: true });
    voice.callbacks.onAudio({ pcm: new Uint8Array([1, 2, 3, 4]), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    const audio = await guest.waitFor('audio');
    expect(audio).toMatchObject({ recipient: 'guest', source: 'arbio-station', modeEpoch: 0, pcm: Buffer.from([1, 2, 3, 4]).toString('base64') });
    await settle();
    expect(human.events.some(e => e.type === 'audio')).toBe(false);
    expect(operator.events.some(e => e.type === 'audio')).toBe(false);
    human.send({ type: 'playback', itemId: audio.itemId, delivery: 'rendered' });
    await human.waitFor('error', e => e.code === 'invalid_playback');
    guest.send({ type: 'playback', itemId: 'itm_unknown', delivery: 'rendered' });
    await guest.waitFor('error', e => e.code === 'invalid_playback');
    guest.send({ type: 'playback', itemId: audio.itemId, delivery: 'rendered' });
    await settle();
    expect(controller.store.getItem(session.id, audio.itemId!)?.delivery).toBe('rendered');
    // Guest audio reaches voice and STT; human audio is not routed in AI mode, and that expected
    // condition is dropped silently rather than raising a persistent error banner.
    guest.send({ type: 'audio', pcm: pcmBase64(), sampleRate: 16000, sequence: 0, modeEpoch: 0 });
    human.send({ type: 'audio', pcm: pcmBase64(), sampleRate: 16000, sequence: 0, modeEpoch: 0 });
    // A frame claiming a future epoch is not a normal transition: it is reported.
    guest.send({ type: 'audio', pcm: pcmBase64(), sampleRate: 16000, sequence: 1, modeEpoch: 7 });
    await guest.waitFor('error', e => e.code === 'invalid_epoch');
    operator.send({ type: 'audio', pcm: pcmBase64(), sampleRate: 16000, sequence: 0, modeEpoch: 0 });
    await operator.waitFor('error', e => e.code === 'forbidden');
    await settle();
    // The human's only error is the earlier invalid playback claim; no not_in_conversation banner.
    expect(human.events.filter(e => e.type === 'error').map(e => (e as { code: string }).code)).toEqual(['invalid_playback']);
    expect(voice.frames).toHaveLength(1);
  });

  it('rejects playback claims for items whose audio was never dispatched, and keeps in-progress claims partial', async () => {
    const { create, port, providers, controller } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    await controller.runtime(session.id).settled();
    const voice = (providers as FakeProviders).open('voice')[0]!;
    // A text-only assistant item (no audio ever generated) cannot be claimed as played.
    const textOnly = controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Typed fallback', sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'supervisor-text', modeEpoch: 0, final: true })!;
    guest.send({ type: 'playback', itemId: textOnly.id, delivery: 'rendered' });
    await guest.waitFor('error', e => e.code === 'invalid_playback');
    expect(controller.store.getItem(session.id, textOnly.id)?.delivery).toBe('generated');
    // A still-generating item: a "rendered" claim covers only the chunks so far.
    voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'The heating', sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: false });
    voice.callbacks.onAudio({ pcm: new Uint8Array([1, 2]), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    const audio = await guest.waitFor('audio');
    guest.send({ type: 'playback', itemId: audio.itemId, delivery: 'rendered' });
    await settle();
    expect(controller.store.getItem(session.id, audio.itemId!)?.delivery).toBe('partial');
    // The interrupted outcome can still be recorded afterwards (partial is not terminal).
    guest.send({ type: 'playback', itemId: audio.itemId, delivery: 'interrupted' });
    await settle();
    expect(controller.store.getItem(session.id, audio.itemId!)?.delivery).toBe('interrupted');
  });

  it('bounds room credential issuance by the auth timeout and leaves no ghost presence', async () => {
    const { create, port, providers, controller } = await start({ vonage: true });
    const { session, tokens } = await create({ transport: 'vonage' });
    const first = await connect(port, session.id, tokens.guest);
    await controller.runtime(session.id).settled();
    expect((providers as FakeProviders).open('voice')).toHaveLength(1);
    // The replacement socket's room token call hangs (e.g. Vonage API stall).
    (providers as FakeProviders).createRoomToken = () => new Promise<string>(() => undefined);
    const second = new Client(port, session.id, { origin: ORIGIN });
    await second.open();
    second.send({ type: 'authenticate', token: tokens.guest });
    expect(await first.waitClosed()).toBe(4409);
    // Retryable (1013), not the permanent authorization close code the client gives up on.
    expect(await second.waitClosed()).toBe(1013);
    expect(second.events.some(e => e.type === 'error' && e.code === 'room_unavailable')).toBe(true);
    expect(second.events.some(e => e.type === 'ready')).toBe(false);
    await settle();
    await controller.runtime(session.id).settled();
    // Neither socket remains, so the participant must not stay present with running streams.
    expect(controller.store.participantFor(session.id, 'guest')?.connected).toBe(false);
    expect((providers as FakeProviders).open('voice')).toHaveLength(0);
    expect((providers as FakeProviders).open('stt')).toHaveLength(0);
  });

  it('replacement socket that disconnects mid-authentication does not leave a ghost participant', async () => {
    const { create, port, providers, controller } = await start({ vonage: true });
    const { session, tokens } = await create({ transport: 'vonage' });
    await connect(port, session.id, tokens.human);
    await controller.runtime(session.id).settled();
    let entered!: () => void;
    const tokenRequested = new Promise<void>(resolve => { entered = resolve; });
    (providers as FakeProviders).createRoomToken = () => { entered(); return new Promise<string>(() => undefined); };
    const replacement = new Client(port, session.id, { origin: ORIGIN });
    await replacement.open();
    replacement.send({ type: 'authenticate', token: tokens.human });
    await tokenRequested;
    replacement.close();
    await replacement.waitClosed();
    await settle();
    expect(controller.store.participantFor(session.id, 'human')?.connected).toBe(false);
  });

  it('replaces a duplicate participant socket and cleans up on end', async () => {
    const { create, port, providers, controller } = await start();
    const { session, tokens } = await create();
    const first = await connect(port, session.id, tokens.guest);
    await controller.runtime(session.id).settled();
    first.send({ type: 'audio', pcm: pcmBase64(), sampleRate: 16000, sequence: 0, modeEpoch: 0 });
    first.send({ type: 'audio', pcm: pcmBase64(), sampleRate: 16000, sequence: 1, modeEpoch: 0 });
    await settle();
    const second = await connect(port, session.id, tokens.guest);
    expect(await first.waitClosed()).toBe(4409);
    await controller.runtime(session.id).settled();
    expect(controller.store.participantFor(session.id, 'guest')?.connected).toBe(true);
    // The replacement socket's sequence restarts without being treated as stale.
    second.send({ type: 'audio', pcm: pcmBase64(), sampleRate: 16000, sequence: 0, modeEpoch: 0 });
    await settle();
    expect(second.events.some(e => e.type === 'error')).toBe(false);
    expect(providers.open('voice')[0]!.frames.map(f => f.sequence)).toEqual([0, 1, 0]);
    second.send({ type: 'end' });
    expect(await second.waitClosed()).toBe(4410);
    expect(providers.connections.every(c => c.closed)).toBe(true);
    expect(controller.store.get(session.id)?.status).toBe('ended');
    const late = new Client(port, session.id, { origin: ORIGIN });
    await late.open();
    late.send({ type: 'authenticate', token: tokens.guest });
    expect(await late.waitClosed()).toBe(4410);
    expect(late.events.some(e => e.type === 'ready')).toBe(false);
  });

  it('marks presence and closes provider streams when a participant disconnects', async () => {
    const { create, port, providers, controller } = await start();
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    await controller.runtime(session.id).settled();
    expect(providers.open('voice')).toHaveLength(1);
    guest.close();
    await guest.waitClosed();
    await settle();
    await controller.runtime(session.id).settled();
    expect(controller.store.participantFor(session.id, 'guest')?.connected).toBe(false);
    expect(providers.open('voice')).toHaveLength(0);
    expect(providers.open('stt')).toHaveLength(0);
  });
});

describe('configuration', () => {
  it('allows one origin from WEB_ORIGIN / PUBLIC_BASE_URL and reports configured state only from presence', () => {
    const config = loadServerConfig({});
    expect(config).toMatchObject({ host: '127.0.0.1', port: 3001, webOrigin: 'http://localhost:4000', allowedOrigins: ['http://localhost:4000'] });
    expect(config.outboxDir).toMatch(/[\\/]\.data[\\/]outbox$/);
    const prod = loadServerConfig({ HOST: '0.0.0.0', WEB_ORIGIN: 'https://station.example.com', OUTBOX_DIR: '/var/voice/outbox' });
    expect(prod.allowedOrigins).toEqual(['https://station.example.com']);
    expect(prod.allowedHosts).toContain('station.example.com');
    expect(prod.outboxDir).toBe('/var/voice/outbox');
    expect(() => loadServerConfig({ HOST: 'evil host' })).toThrow(/HOST/);
    const provider = providerConfigFrom({ GOOGLE_API_KEY: 'dummy-test-key' }, config, undefined);
    expect(capabilitiesFrom(provider)).toEqual({ voice: true, supervisor: true, transcription: false, translation: false, vonage: false });
  });

  it('validates the Arbio API, intake and grant secrets (all required in production)', () => {
    const secret = 'x'.repeat(32);
    expect(loadServerConfig({ ARBIO_API_URL: 'http://127.0.0.1:8787', INTAKE_WEBHOOK_SECRET: secret, VOICE_GRANT_SECRET: secret }))
      .toMatchObject({ arbioApiUrl: 'http://127.0.0.1:8787', intakeSecret: secret, grantSecret: secret });
    expect(() => loadServerConfig({ ARBIO_API_URL: 'http://127.0.0.1:8787' })).toThrow(/together/);
    expect(() => loadServerConfig({ VOICE_GRANT_SECRET: 'short' })).toThrow(/32 bytes/);
    expect(() => loadServerConfig({ ARBIO_API_URL: 'http://169.254.169.254', INTAKE_WEBHOOK_SECRET: secret })).toThrow(/metadata/);
    expect(() => loadServerConfig({ NODE_ENV: 'production' })).toThrow(/required in production/);
    expect(() => loadServerConfig({ NODE_ENV: 'production', ARBIO_API_URL: 'https://api.example.com', INTAKE_WEBHOOK_SECRET: secret })).toThrow(/VOICE_GRANT_SECRET/);
    expect(providerConfigFrom({ GRADIUM_VOICE_IT: 'it-voice-1' }, loadServerConfig({}), undefined).gradiumVoices).toEqual({ it: 'it-voice-1' });
  });

  it('uses Gradium native S2S as the only human interpretation engine, with the verified model defaults', () => {
    const config = loadServerConfig({});
    const both = { GOOGLE_API_KEY: 'dummy-google', GRADIUM_API_KEY: 'dummy-gradium' };
    const provider = providerConfigFrom(both, config, undefined);
    expect(provider).toMatchObject({ liveModel: 'gemini-3.8-live', supervisorModel: 'gemini-3.5-flash', translationModel: GRADIUM_S2S_MODEL });
    // Translation capability depends on Gradium alone; Google never enables or disables it.
    expect(capabilitiesFrom(providerConfigFrom({ GRADIUM_API_KEY: 'dummy-gradium' }, config, undefined)).translation).toBe(true);
    expect(capabilitiesFrom(providerConfigFrom({ GOOGLE_API_KEY: 'dummy-google' }, config, undefined)).translation).toBe(false);
    expect(() => providerConfigFrom({ GEMINI_LIVE_MODEL: 'bad model/../x' }, config, undefined)).toThrow(/invalid format/);
    expect(providerConfigFrom({ GEMINI_SUPERVISOR_MODEL: 'dummy-supervisor-1' }, config, undefined).supervisorModel).toBe('dummy-supervisor-1');
  });
});
