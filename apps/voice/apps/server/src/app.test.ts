import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as contextModule from '@arbio-station/context';
import type { ServerEvent, SessionCreated, SessionSnapshot, VoiceContextResult, VoiceToolResult } from '@arbio-station/voice-contracts';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeContext, createFakeProviders, DEMO_UNIT, pcmBase64, wifiSource, type FakeProviders } from '../../../packages/core/src/testing/fakes';
import { createArbioStationServer, type ArbioStationServer } from './app';
import { CentralError, type CentralApi } from './central/client';
import { CentralRelay } from './central/relay';
import type { PacingClock } from './socket';
import { capabilitiesFrom, GRADIUM_S2S_MODEL, loadServerConfig, providerConfigFrom } from './config';
import { bindContext } from './wiring';

const ORIGIN = 'http://localhost:5173';
const running: ArbioStationServer[] = [];
afterEach(async () => { for (const app of running.splice(0)) await app.close(); });

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** Snapshot pacing on a clock only the test moves, so budget decisions never depend on machine load. */
class ManualPacingClock implements PacingClock {
  private current = 0;
  private readonly timers = new Set<{ at: number; fn: () => void }>();
  now(): number { return this.current; }
  schedule(fn: () => void, ms: number): () => void {
    const timer = { at: this.current + ms, fn };
    this.timers.add(timer);
    return () => { this.timers.delete(timer); };
  }
  /** Moves time forward and runs every flush that falls due, in due order. */
  advance(ms: number): void {
    const target = this.current + ms;
    for (let next = this.nextDue(target); next; next = this.nextDue(target)) {
      this.timers.delete(next);
      this.current = Math.max(this.current, next.at);
      next.fn();
    }
    this.current = target;
  }
  private nextDue(until: number) {
    return [...this.timers].filter(t => t.at <= until).sort((a, b) => a.at - b.at)[0];
  }
}

async function start(
  caps: Parameters<typeof createFakeProviders>[0] = {},
  options: { pacingClock?: PacingClock; central?: CentralRelay; operatorToken?: string } = {}
) {
  const providers = createFakeProviders(caps);
  const context = createFakeContext();
  const controller = new SessionController({ providers, context, persistence: new MemoryPersistence(), unitId: DEMO_UNIT, webOrigin: ORIGIN });
  const port = await freePort();
  const app = createArbioStationServer({ controller, allowedOrigins: [ORIGIN], allowedHosts: [`127.0.0.1:${port}`], authTimeoutMs: 300, ...options });
  running.push(app);
  await new Promise<void>(resolve => app.server.listen(port, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${port}`;
  const api = (path: string, init: RequestInit & { token?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    return fetch(`${base}${path}`, { ...init, headers });
  };
  const create = async (body: object = {}): Promise<SessionCreated> => {
    const res = await api('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });
    expect(res.status).toBe(201);
    return res.json() as Promise<SessionCreated>;
  };
  return { providers, context, controller, port, base, api, create };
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

  it('creates sessions with distinct high-entropy capabilities and fragment-only links', async () => {
    const { create } = await start();
    const created = await create({ language: 'fr', humanLanguage: 'de' });
    const tokens = Object.values(created.tokens);
    expect(new Set(tokens).size).toBe(3);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const role of ['guest', 'human', 'operator'] as const) {
      const url = new URL(created.links[role]);
      expect(url.search).not.toContain(created.tokens[role]);
      expect(url.hash).toBe(`#token=${created.tokens[role]}`);
      expect(url.searchParams.get('role')).toBe(role);
    }
    expect(created.session).toMatchObject({ language: 'fr', humanLanguage: 'de', mode: 'ai', modeEpoch: 0, transport: 'local', demo: false });
  });

  it('guards creation by exact origin, schema and size', async () => {
    const { api } = await start();
    const post = (body: string, origin = ORIGIN) => api('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body });
    expect((await post('{}', 'http://evil.example')).status).toBe(403);
    expect((await post(JSON.stringify({ language: 'xx' }))).status).toBe(400);
    expect((await post(JSON.stringify({ role: 'operator' }))).status).toBe(400);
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
    for (const [path, method] of [['guidance', 'GET'], ['export', 'GET'], ['documents', 'GET'], ['documents', 'POST'], ['documents/doc-1/approve', 'POST'], ['mode', 'POST']] as const) {
      const res = await api(`/api/sessions/${id}/${path}`, { method, token: tokens.guest, headers: json, ...(method === 'POST' ? { body: '{"mode":"direct"}' } : {}) });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect((await api(`/api/sessions/${id}/mode`, { method: 'POST', token: tokens.human, headers: json, body: '{"mode":"direct"}' })).status).toBe(403);
    expect((await api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.human, headers: json, body: '{}' })).status).toBe(403);
    expect((await api(`/api/sessions/${id}/guidance`, { token: tokens.human })).status).toBe(200);
    expect((await api(`/api/sessions/${id}/export`, { token: tokens.human })).status).toBe(200);
    const res = await api(`/api/sessions/${id}/mode`, { method: 'POST', token: tokens.operator, headers: json, body: '{"mode":"translated"}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: 'translated', modeEpoch: 1 });
    expect((await api(`/api/sessions/${id}/mode`, { method: 'POST', token: tokens.operator, headers: json, body: '{"mode":"translated","modeEpoch":9}' })).status).toBe(400);
  });

  it('uploads PDFs as unapproved, approves operator-only and preserves unit scope', async () => {
    const { create, api, context } = await start();
    const { session, tokens } = await create();
    const id = session.id;
    const form = (bytes: string, title = 'Dummy guide') => {
      const data = new FormData();
      data.set('title', title);
      data.set('file', new Blob([bytes], { type: 'application/pdf' }), 'guide.pdf');
      return data;
    };
    const uploaded = await api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.operator, headers: { origin: ORIGIN }, body: form('%PDF-1.4 dummy') });
    expect(uploaded.status).toBe(201);
    const doc = await uploaded.json() as { id: string; approved: boolean; unitId: string };
    expect(doc).toMatchObject({ approved: false, unitId: DEMO_UNIT });
    expect((await api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.operator, body: form('not a pdf') })).status).toBe(400);
    expect((await api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.operator, body: form('%PDF-1.4', '') })).status).toBe(400);
    const big = await api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.operator, body: form(`%PDF-${'x'.repeat(10 * 1024 * 1024 + 10)}`) });
    expect(big.status).toBe(413);
    expect((await api(`/api/sessions/${id}/documents/${doc.id}/approve`, { method: 'POST', token: tokens.human })).status).toBe(403);
    expect((await api(`/api/sessions/${id}/documents/..%2F..%2Fetc/approve`, { method: 'POST', token: tokens.operator })).status).toBe(400);
    const approved = await api(`/api/sessions/${id}/documents/${doc.id}/approve`, { method: 'POST', token: tokens.operator });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ approved: true });
    context.documents.push({ id: 'doc-other', title: 'x', unitId: 'other-unit', version: 'v1', kind: 'house', pages: [], approved: false, createdAt: '' });
    expect((await api(`/api/sessions/${id}/documents/doc-other/approve`, { method: 'POST', token: tokens.operator })).status).toBe(404);
    const listed = await (await api(`/api/sessions/${id}/documents`, { token: tokens.human })).json() as { documents: { id: string }[] };
    expect(listed.documents.map(d => d.id)).toEqual([doc.id]);
    // Approval without a body keeps the repository's private default (no disclosure passed).
    expect(context.approvals.at(-2)).toEqual({ id: doc.id, unitId: DEMO_UNIT });
  });

  it('passes an explicit, validated disclosure decision to the repository on approval', async () => {
    const { create, api, context, controller } = await start();
    const { session, tokens } = await create();
    const id = session.id;
    const json = { 'content-type': 'application/json', origin: ORIGIN };
    const upload = async () => {
      const data = new FormData();
      data.set('title', 'Dummy house guide');
      data.set('file', new Blob(['%PDF-1.4 dummy'], { type: 'application/pdf' }), 'guide.pdf');
      return (await (await api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.operator, headers: { origin: ORIGIN }, body: data })).json()) as { id: string };
    };
    const doc = await upload();
    const approve = (body: string) => api(`/api/sessions/${id}/documents/${doc.id}/approve`, { method: 'POST', token: tokens.operator, headers: json, body });
    // Malformed disclosure objects are rejected before reaching the repository.
    for (const body of ['{"disclosure":{"maySpeak":"yes","mayDisplay":false}}', '{"disclosure":{"maySpeak":true}}', '{"disclosure":{"maySpeak":true,"mayDisplay":true,"staffPrivate":false}}', '{"approved":true}', '[]']) {
      expect((await approve(body)).status, body).toBe(400);
    }
    expect(context.approvals).toHaveLength(0);
    const res = await approve('{"disclosure":{"maySpeak":true,"mayDisplay":false}}');
    expect(res.status).toBe(200);
    expect(context.approvals.at(-1)).toEqual({ id: doc.id, unitId: DEMO_UNIT, disclosure: { maySpeak: true, mayDisplay: false } });
    expect(await res.json()).toMatchObject({ approved: true, disclosure: { maySpeak: true, mayDisplay: false } });
    // The bare form is the same decision; an explicit all-false decision stays private.
    const second = await upload();
    expect((await api(`/api/sessions/${id}/documents/${second.id}/approve`, { method: 'POST', token: tokens.operator, headers: json, body: '{"maySpeak":false,"mayDisplay":false}' })).status).toBe(200);
    expect(context.approvals.at(-1)?.disclosure).toEqual({ maySpeak: false, mayDisplay: false });
    const event = controller.store.get(id)!.events.filter(e => e.type === 'document_approved').at(0);
    expect(event?.detail).toMatchObject({ documentId: doc.id, maySpeak: true, mayDisplay: false });
  });

  it('maps known PDF failures to clear user-facing errors without leaking repository internals', async () => {
    const { create, api, context } = await start();
    const { session, tokens } = await create();
    const id = session.id;
    const internal = 'pdfjs: XRef parse failure at /private/var/data/context/store-7f.json';
    const coded = (code: string) => Object.assign(new Error(internal), { code, details: { path: '/private/var/data' } });
    const upload = () => {
      const data = new FormData();
      data.set('title', 'Dummy');
      data.set('file', new Blob(['%PDF-1.4 dummy'], { type: 'application/pdf' }), 'guide.pdf');
      return api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.operator, headers: { origin: ORIGIN }, body: data });
    };
    for (const [code, status, error] of [['PDF_MALFORMED', 422, 'pdf_malformed'], ['PDF_PASSWORD_PROTECTED', 422, 'pdf_password_protected'], ['PDF_TOO_MANY_PAGES', 422, 'pdf_too_many_pages'], ['STORE_LIMIT_EXCEEDED', 507, 'storage_limited']] as const) {
      context.failNextIngest = coded(code);
      const res = await upload();
      const text = await res.text();
      expect(res.status, code).toBe(status);
      expect(JSON.parse(text)).toMatchObject({ error });
      expect(JSON.parse(text).message).toMatch(/\S/);
      expect(text).not.toContain('pdfjs');
      expect(text).not.toContain('/private');
    }
    // Unknown failures stay generic.
    context.failNextIngest = new Error(internal);
    const unknown = await upload();
    expect(unknown.status).toBe(422);
    const unknownText = await unknown.text();
    expect(JSON.parse(unknownText)).toMatchObject({ error: 'ingest_failed' });
    expect(unknownText).not.toContain('pdfjs');
    // Approval of a scanned PDF explains OCR is required.
    const doc = await (await upload()).json() as { id: string };
    context.failNextApprove = coded('OCR_REQUIRED');
    const blocked = await api(`/api/sessions/${id}/documents/${doc.id}/approve`, { method: 'POST', token: tokens.operator });
    const blockedText = await blocked.text();
    expect(blocked.status).toBe(422);
    expect(JSON.parse(blockedText)).toMatchObject({ error: 'ocr_required' });
    expect(JSON.parse(blockedText).message).toMatch(/OCR/);
    expect(blockedText).not.toContain('/private');
    context.failNextApprove = coded('INVALID_INPUT');
    expect((await api(`/api/sessions/${id}/documents/${doc.id}/approve`, { method: 'POST', token: tokens.operator })).status).toBe(400);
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

  it('revokes document mutation authority when the session ends, without affecting active sessions', async () => {
    const { create, api, context } = await start();
    const ended = await create();
    const active = await create();
    const json = { 'content-type': 'application/json', origin: ORIGIN };
    const form = () => {
      const data = new FormData();
      data.set('title', 'Dummy house guide');
      data.set('file', new Blob(['%PDF-1.4 dummy'], { type: 'application/pdf' }), 'guide.pdf');
      return data;
    };
    const upload = (id: string, token: string) => api(`/api/sessions/${id}/documents`, { method: 'POST', token, headers: { origin: ORIGIN }, body: form() });
    const approve = (id: string, token: string, docId: string, body = '{"disclosure":{"maySpeak":true,"mayDisplay":true}}') =>
      api(`/api/sessions/${id}/documents/${docId}/approve`, { method: 'POST', token, headers: json, body });
    // Uploaded while active, still pending review when the session ends.
    const pending = await (await upload(ended.session.id, ended.tokens.operator)).json() as { id: string };
    expect((await api(`/api/sessions/${ended.session.id}/end`, { method: 'POST', token: ended.tokens.operator })).status).toBe(200);
    const documentsBefore = context.documents.length;
    const approvalsBefore = context.approvals.length;

    const blockedUpload = await upload(ended.session.id, ended.tokens.operator);
    expect(blockedUpload.status).toBe(409);
    expect(await blockedUpload.json()).toEqual({ error: 'session_ended' });
    for (const body of ['{"disclosure":{"maySpeak":true,"mayDisplay":true}}', '{"maySpeak":true,"mayDisplay":false}', '{}']) {
      const blocked = await approve(ended.session.id, ended.tokens.operator, pending.id, body);
      expect(blocked.status, body).toBe(409);
      expect(await blocked.json()).toEqual({ error: 'session_ended' });
    }
    expect(context.documents).toHaveLength(documentsBefore);
    expect(context.approvals).toHaveLength(approvalsBefore);
    expect(context.documents.find(d => d.id === pending.id)).toMatchObject({ approved: false });
    // Role checks still come first: an ended session's guest is forbidden, not merely "ended".
    expect((await upload(ended.session.id, ended.tokens.guest)).status).toBe(403);
    // Read-only review of the ended session stays available.
    expect((await api(`/api/sessions/${ended.session.id}/documents`, { token: ended.tokens.operator })).status).toBe(200);
    expect((await api(`/api/sessions/${ended.session.id}/export`, { token: ended.tokens.operator })).status).toBe(200);

    // An active operator of the same unit keeps full, strictly validated authority.
    const fresh = await upload(active.session.id, active.tokens.operator);
    expect(fresh.status).toBe(201);
    const freshDoc = await fresh.json() as { id: string };
    expect((await approve(active.session.id, active.tokens.operator, freshDoc.id, '{"disclosure":{"maySpeak":"yes","mayDisplay":true}}')).status).toBe(400);
    const approved = await approve(active.session.id, active.tokens.operator, freshDoc.id);
    expect(approved.status).toBe(200);
    expect(context.approvals.at(-1)).toEqual({ id: freshDoc.id, unitId: DEMO_UNIT, disclosure: { maySpeak: true, mayDisplay: true } });
  });

  it('judges document authority at initiation: an ingest already running when the session ends completes privately', async () => {
    const { create, api, context, controller } = await start();
    const { session, tokens } = await create();
    const id = session.id;
    const original = context.repository.ingestPdf.bind(context.repository);
    // The session ends while the repository call is in flight (no cancellation/rollback exists).
    context.repository.ingestPdf = async (bytes, input) => {
      await controller.end(id, 'operator', 'ended during dummy ingest');
      return original(bytes, input);
    };
    const data = new FormData();
    data.set('title', 'Dummy house guide');
    data.set('file', new Blob(['%PDF-1.4 dummy'], { type: 'application/pdf' }), 'guide.pdf');
    const res = await api(`/api/sessions/${id}/documents`, { method: 'POST', token: tokens.operator, headers: { origin: ORIGIN }, body: data });
    expect(res.status).toBe(201);
    const doc = await res.json() as { id: string };
    expect(controller.isActive(id)).toBe(false);
    // Completed, private by default, and still on the session's evidence trail.
    expect(context.documents.find(d => d.id === doc.id)).toMatchObject({ approved: false, disclosure: { maySpeak: false, mayDisplay: false } });
    expect(controller.store.get(id)!.events.some(e => e.type === 'document_ingested')).toBe(true);
    // Anything initiated after the end is refused: the late document cannot be disclosed.
    const approve = await api(`/api/sessions/${id}/documents/${doc.id}/approve`, { method: 'POST', token: tokens.operator, headers: { 'content-type': 'application/json', origin: ORIGIN }, body: '{"disclosure":{"maySpeak":true,"mayDisplay":true}}' });
    expect(approve.status).toBe(409);
    expect(context.approvals).toHaveLength(0);
  });

  it('rejects unexpected Host headers (DNS rebinding)', async () => {
    const { port } = await start();
    const http = await import('node:http');
    const status = await new Promise<number>(resolve => {
      http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
    });
    expect(status).toBe(421);
  });

  it('requires guestToken or operatorToken on POST /api/sessions when central is configured', async () => {
    const fakeCentralApi: CentralApi = {
      openConversation: async () => ({ conversationId: 'cnv-1', cursor: '0', unitId: 'unt-A', reservationId: 'rsv-A', verification: 'verified' }),
      submitTurn: async () => { throw new Error('unused'); },
      endConversation: async () => undefined,
      streamEvents: async (_t, _c, cursor, _onFrame, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve(cursor), { once: true }))
    };
    const central = new CentralRelay({ api: fakeCentralApi, speaker: { say: () => undefined } });
    const { api, controller } = await start({}, { central, operatorToken: 'secret-operator-bearer-token' });

    const noTokenRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({})
    });
    expect(noTokenRes.status).toBe(401);

    const emptyTokenRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ guestToken: '   ' })
    });
    expect(emptyTokenRes.status).toBe(401);

    const wrongOperatorRes = await api('/api/sessions', {
      method: 'POST',
      token: 'wrong-operator-token',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({})
    });
    expect(wrongOperatorRes.status).toBe(401);
    expect(controller.store.all()).toHaveLength(0);

    const operatorRes = await api('/api/sessions', {
      method: 'POST',
      token: 'secret-operator-bearer-token',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ unitId: 'unt-operator' })
    });
    expect(operatorRes.status).toBe(201);
    const operatorCreated = await operatorRes.json() as SessionCreated;
    expect(operatorCreated.session.unitId).toBe('unt-operator');
    expect(operatorCreated.tokens.operator).toBeTruthy();
  });

  it('binds guestToken sessions to central verified unitId/reservationId and prevents cross-unit IDOR', async () => {
    const fakeCentralApi: CentralApi = {
      openConversation: async (token) => {
        if (token === 'guest-token-for-unt-A') {
          return {
            conversationId: 'cnv-unt-A',
            cursor: '0',
            unitId: 'unt-A',
            reservationId: 'rsv-A',
            verification: 'verified'
          };
        }
        throw new CentralError(401, 'unauthenticated', false);
      },
      submitTurn: async () => { throw new Error('unused'); },
      endConversation: async () => undefined,
      streamEvents: async (_t, _c, cursor, _onFrame, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve(cursor), { once: true }))
    };
    const central = new CentralRelay({ api: fakeCentralApi, speaker: { say: () => undefined } });
    const { api, controller } = await start({}, { central });

    // Rejected guestToken returns 401 and creates no session in store.
    const rejectedRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ guestToken: 'invalid-guest-token', unitId: 'unt-B' })
    });
    expect(rejectedRes.status).toBe(401);
    expect(controller.store.all()).toHaveLength(0);

    // Valid guestToken for unt-A attempting to claim unt-B / rsv-B is bound strictly to unt-A / rsv-A.
    const createdRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        guestToken: 'guest-token-for-unt-A',
        unitId: 'unt-B',
        reservationId: 'rsv-B'
      })
    });
    expect(createdRes.status).toBe(201);
    const body = await createdRes.json() as {
      session: SessionSnapshot;
      tokens: Record<string, string>;
      links: Record<string, string>;
      verification: string;
    };
    expect(body.verification).toBe('verified');
    expect(body.session.unitId).toBe('unt-A');
    expect(body.session.unitId).not.toBe('unt-B');
    expect(body.session.reservationId).toBe('rsv-A');
    expect(Object.keys(body.tokens)).toEqual(['guest']);
    expect(Object.keys(body.links)).toEqual(['guest']);
    expect(controller.store.get(body.session.id)?.unitId).toBe('unt-A');
    expect(controller.store.get(body.session.id)?.reservationId).toBe('rsv-A');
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
    // Pacing time moves only when the test says so: under machine load, slow connects must not
    // refill the budget, and a paced flush must not land inside a connect's observation window.
    const clock = new ManualPacingClock();
    const { create, port, controller } = await start({}, { pacingClock: clock });
    const { session, tokens } = await create();
    const guest = await connect(port, session.id, tokens.guest);
    await controller.runtime(session.id).settled();
    // ~840 KB (UTF-8) per full snapshot, ~3.2 s of budget each.
    for (let i = 0; i < 35; i += 1) {
      controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: `${i} ${'€'.repeat(7_990)}`, sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'fake', modeEpoch: 0, final: true });
    }
    clock.advance(100);
    await guest.waitFor('snapshot', e => e.session.transcript.length >= 35, 2_000);
    const operatorConnect = async () => {
      const client = new Client(port, session.id, { origin: ORIGIN });
      await client.open();
      client.send({ type: 'authenticate', token: tokens.operator });
      await client.waitFor('ready');
      // A connect-time snapshot is sent right after `ready`, so it precedes the reply to any later
      // command on the same socket: once that reply is in, no direct snapshot can still arrive.
      client.send({ type: 'authenticate', token: tokens.operator });
      await client.waitFor('error', e => e.code === 'already_authenticated', 5_000);
      clock.advance(150);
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
    // Two ~840 KB snapshots charged (guest flush + first operator load) put the paced flush ~6.5 s out.
    clock.advance(10_000);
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
    const textOnly = controller.store.appendTranscript(session.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Typed fallback', sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 'local-demo', modeEpoch: 0, final: true })!;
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
  it('refuses non-loopback hosts and reports configured state only from presence', () => {
    expect(() => loadServerConfig({ HOST: '0.0.0.0' })).toThrow(/loopback/);
    const config = loadServerConfig({});
    expect(config).toMatchObject({ host: '127.0.0.1', port: 3001, unitId: 'kastanienhof-3b' });
    expect(loadServerConfig({ ARBIO_STATION_UNIT_ID: 'demo-unit-01' }).unitId).toBe('demo-unit-01');
    const provider = providerConfigFrom({ GOOGLE_API_KEY: 'dummy-test-key' }, config, undefined);
    expect(capabilitiesFrom(provider)).toEqual({ voice: true, supervisor: true, transcription: false, translation: false, vonage: false });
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

describe('cross-unit grounding, Italian language, and VOICE_EXTENDED_TOOLS wiring', () => {
  it('resolves Vienna Hofgarten Top 12 vs Berlin Kastanienhof 3B scope before Gemini Live connects and never leaks kastanienhof-3b', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'arbio-voice-unit-grounding-'));
    try {
      const providers = createFakeProviders();
      const capturedContexts: VoiceContextResult[] = [];
      const capturedTools: VoiceToolResult[] = [];
      const baseConnectVoice = providers.connectVoice.bind(providers);
      providers.connectVoice = async (language, modeEpoch, callbacks) => {
        const inner = await baseConnectVoice(language, modeEpoch, callbacks);
        return {
          ...inner,
          provideContext: (_id, result) => { capturedContexts.push(result); },
          provideToolResult: (_id, result) => { capturedTools.push(result); }
        };
      };
      const context = await bindContext(contextModule, {
        dataDir: join(tmpDir, 'context'),
        voiceExtendedTools: true,
        tavilyApiKey: 'tvly-test-dummy-key',
        resolveStayStatus: async ({ sessionId }) => central.stayOf(sessionId)
      });
      // Default controller unit is kastanienhof-3b (production default) — Vienna guest must NEVER get it!
      const controller = new SessionController({
        providers,
        context,
        persistence: new MemoryPersistence(),
        unitId: 'kastanienhof-3b',
        webOrigin: ORIGIN
      });
      const fakeCentralApi: CentralApi = {
        async openConversation(token) {
          if (token.includes('vienna')) {
            return {
              conversationId: 'cnv-vienna-12',
              cursor: '0',
              scope: { verification: 'verified', unitId: 'hofgarten-top-12', reservationId: 'rsv-vie-12' }
            };
          }
          if (token.includes('berlin-slug')) {
            return {
              conversationId: 'cnv-berlin-3b',
              cursor: '0',
              scope: { verification: 'verified', unitId: 'unit-ber-kas-3b', reservationId: 'rsv-ber-3b' }
            };
          }
          return {
            conversationId: 'cnv-unverified',
            cursor: '0',
            scope: { verification: 'unverified', unitId: null, reservationId: null }
          };
        },
        async getConversation(_token, conversationId) {
          return {
            conversationId,
            cursor: '5',
            status: 'open',
            scope: { verification: 'verified', unitId: 'unit-vie-hof-12', reservationId: 'rsv-vie-existing' }
          };
        },
        async getGuestStay(token) {
          if (token.includes('vienna')) {
            return {
              reservationId: 'rsv-vie-12',
              stage: 'in_stay',
              checkIn: '15:00',
              checkOut: '10:00',
              property: { name: 'Hofgarten Residenz', city: 'Wien' },
              unit: { name: 'Hofgarten Penthouse', floorInfo: 'Top 12' },
              wifi: { ssid: 'Hofgarten-PH', password: 'SECRET-NEVER-SPEAK-9999' }
            };
          }
          return null;
        },
        async submitTurn(_token, conversationId, body) {
          return {
            accepted: true,
            conversationId,
            turnId: body.turnId,
            revision: body.revision,
            duplicate: false,
            runId: null,
            caseIds: [],
            problemIds: [],
            nextCursor: '1',
            acknowledgement: null
          };
        },
        async endConversation() {},
        async streamEvents(_token, _conversationId, cursor, _onFrame, signal) {
          return new Promise(resolve => signal.addEventListener('abort', () => resolve(cursor), { once: true }));
        }
      };
      const central = new CentralRelay({
        api: fakeCentralApi,
        speaker: { say: (sessionId, text) => { controller.stationLine(sessionId, text); } },
        sleep: async () => {}
      });

      const port = await freePort();
      const app = createArbioStationServer({
        controller,
        central,
        allowedOrigins: [ORIGIN],
        allowedHosts: [`127.0.0.1:${port}`],
        authTimeoutMs: 500
      });
      running.push(app);
      await new Promise<void>(resolve => app.server.listen(port, '127.0.0.1', () => resolve()));

      // 1. Vienna guest with Italian ('it'), Authorization Bearer header, and existing conversationId
      const vieRes = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          authorization: 'Bearer guest_token_vienna_italiano_12345'
        },
        body: JSON.stringify({
          language: 'it',
          humanLanguage: 'de',
          conversationId: 'cnv-existing-vienna',
          unitId: 'Hofgarten Penthouse'
        })
      });
      expect(vieRes.status).toBe(201);
      const vieCreated = await vieRes.json() as {
        session: SessionSnapshot;
        tokens: { guest: string };
        conversationId?: string;
      };
      expect(vieCreated.session.language).toBe('it');
      expect(vieCreated.session.unitId).toBe('unt-f7264edf7620');
      expect(vieCreated.session.reservationId).toBe('rsv-vie-existing');
      expect(vieCreated.conversationId).toBe('cnv-existing-vienna');

      const guestWs = await connect(port, vieCreated.session.id, vieCreated.tokens.guest);
      await controller.runtime(vieCreated.session.id).settled();
      const voiceConn = providers.open('voice')[0]!;
      expect(voiceConn.options.language).toBe('it');

      // Trigger get_house_context BEFORE any guest turn — must return Vienna Hofgarten (10:00 / Hofgarten-PH), NEVER Kastanienhof!
      voiceConn.callbacks.onContextRequest?.({ id: 'ctx-vie-1', query: 'wifi router checkout time' });
      await settle(60);
      const houseResult = capturedContexts.at(-1);
      expect(houseResult?.status).toBe('ok');
      const combinedVie = JSON.stringify(houseResult?.sources ?? []);
      expect(combinedVie).toMatch(/Hofgarten-PH|10:00/);
      expect(combinedVie).not.toMatch(/Kastanienhof|10435/i);

      // Extended tool get_stay_status works via wired executeVoiceTool and omits raw Wi-Fi password!
      voiceConn.callbacks.onToolRequest?.({ id: 'tool-stay-1', name: 'get_stay_status', args: {} });
      await settle(60);
      const stayToolResult = capturedTools.at(-1);
      expect(stayToolResult).toMatchObject({
        status: 'ok',
        data: expect.objectContaining({
          propertyName: 'Hofgarten Residenz',
          city: 'Wien',
          checkOut: '10:00',
          wifiNetworkName: 'Hofgarten-PH'
        })
      });
      expect(JSON.stringify(stayToolResult)).not.toContain('SECRET-NEVER-SPEAK-9999');

      // Extended tool pin_guest_card pins a companion card cleanly
      voiceConn.callbacks.onToolRequest?.({
        id: 'tool-pin-1',
        name: 'pin_guest_card',
        args: { title: 'Naschmarkt Cafés', body: '5 minutes walk from Hofgartengasse 12.', category: 'places' }
      });
      await guestWs.waitFor('snapshot', e => e.session.cards.some(c => c.title === 'Naschmarkt Cafés'));
      guestWs.close();

      // 2. Berlin guest with slug alias unit-ber-kas-3b resolves to kastanienhof-3b
      const berRes = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ guestToken: 'guest_token_berlin-slug_12345', language: 'de' })
      });
      expect(berRes.status).toBe(201);
      const berCreated = await berRes.json() as { session: SessionSnapshot };
      expect(berCreated.session.unitId).toBe('kastanienhof-3b');

      // 3. Unverified guest token is rejected (401) and creates no session even if body claims kastanienhof-3b
      const sessionsBeforeUnverified = controller.store.all().length;
      const unvRes = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ guestToken: 'guest_token_unverified_12345', unitId: 'kastanienhof-3b' })
      });
      expect(unvRes.status).toBe(401);
      expect(controller.store.all()).toHaveLength(sessionsBeforeUnverified);
      expect(await context.repository.search('wifi checkout', 'unverified-stay')).toEqual([]);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('wires search_public_web and inspect_public_page in bindContext with unit neighborhood anchoring', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'arbio-voice-tavily-wiring-'));
    try {
      const seenSearches: Array<{ query: string; country?: string }> = [];
      const seenExtracts: Array<{ url: string; focusQuery?: string }> = [];
      const context = await bindContext(
        {
          ...contextModule,
          async searchPublicWeb(_cfg, query, opts) {
            seenSearches.push({ query, ...(opts?.country ? { country: opts.country } : {}) });
            return [{
              id: 'tavily-cafe-1',
              title: 'Café Savoy Wien',
              unitId: 'public-web',
              version: 'tavily-fast-v1',
              excerpt: 'Classic Viennese coffee house on Linke Wienzeile near Naschmarkt.',
              kind: 'web',
              maySpeak: true,
              mayDisplay: true,
              url: 'https://example.com/savoy'
            }];
          },
          async extractPublicPage(_cfg, url, opts) {
            seenExtracts.push({ url, ...(opts?.focusQuery ? { focusQuery: opts.focusQuery } : {}) });
            return [{
              id: 'tavily-ext-1',
              title: 'Café Savoy Opening Hours',
              unitId: 'public-web',
              version: 'tavily-extract-v1',
              excerpt: 'Open Monday to Saturday 08:00 to 23:00.',
              kind: 'web',
              maySpeak: true,
              mayDisplay: true,
              url
            }];
          }
        },
        {
          dataDir: join(tmpDir, 'context'),
          voiceExtendedTools: true,
          tavilyApiKey: 'tvly-test-key'
        }
      );

      expect(context.executeVoiceTool).toBeTypeOf('function');
      const webRes = await context.executeVoiceTool!({
        sessionId: 'sess-1',
        unitId: 'hofgarten-top-12',
        request: { id: 'call-web-1', name: 'search_public_web', args: { query: 'best coffee house open morning', category: 'places' } }
      });
      expect(webRes.status).toBe('ok');
      expect(seenSearches[0]?.query).toContain('Margareten 1050 Wien');
      expect(seenSearches[0]?.country).toBe('austria');
      expect(webRes.cards?.[0]?.title).toBe('Café Savoy Wien');

      const pageRes = await context.executeVoiceTool!({
        sessionId: 'sess-1',
        unitId: 'hofgarten-top-12',
        request: { id: 'call-page-1', name: 'inspect_public_page', args: { url: 'https://example.com/savoy', focus: 'opening hours' } }
      });
      expect(pageRes.status).toBe('ok');
      expect(seenExtracts[0]).toEqual({ url: 'https://example.com/savoy', focusQuery: 'opening hours' });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
