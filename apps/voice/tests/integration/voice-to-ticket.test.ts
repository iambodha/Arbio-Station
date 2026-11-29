/**
 * Voice → ticket, end to end inside one process: the real Gemini Live adapter (with a fake Live
 * socket), the real core, the real HTTP/WebSocket server, and a fetch double of the Arbio API.
 * Synthetic data only.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { LiveServerMessage, type LiveCallbacks, type LiveConnectConfig, type LiveSendClientContentParameters, type LiveSendToolResponseParameters } from '@google/genai';
import type { ConversationUpsert, GuestCaseInput, IntentInput } from '@arbio-station/api-client';
import type { GuestSessionCreated, OperatorAccess, ServerEvent, SourceReference, TicketProposal } from '@arbio-station/voice-protocol';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeProviders } from '../../packages/core/src/testing/fakes';
import { connectVoice } from '../../packages/providers/src/voice';
import { createArbioStationServer, type ArbioStationServer } from '../../apps/server/src/app';
import { createArbioApi } from '../../apps/server/src/arbio/api';
import { signGrant } from '../../apps/server/src/grants';
import { createVoiceServices } from '../../apps/server/src/services';
import {
  createFakeArbioApi, DOOR_CODE, GUEST_TOKEN, listenInTestRange, TEST_GRANT_SECRET, TEST_INTAKE_SECRET, TEST_RESERVATION, TEST_UNIT, WIFI_PASSWORD
} from '../../apps/server/src/testing/fakeArbioApi';

const ORIGIN = 'http://localhost:4000';
const RANGE_HOSTS = Array.from({ length: 100 }, (_, i) => `127.0.0.1:${28_000 + i}`);
const running: ArbioStationServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const app of running.splice(0)) await app.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class WsClient {
  readonly events: ServerEvent[] = [];
  readonly ws: WebSocket;
  private readonly opened: Promise<void>;
  constructor(port: number, sessionId: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/api/sessions/${sessionId}/socket`, { headers: { origin: ORIGIN } });
    this.ws.on('message', data => this.events.push(JSON.parse((Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)).toString('utf8')) as ServerEvent));
    this.opened = new Promise((resolve, reject) => { this.ws.once('open', () => resolve()); this.ws.once('error', reject); });
  }
  async auth(token: string): Promise<void> {
    await this.opened;
    this.ws.send(JSON.stringify({ type: 'authenticate', token }));
    await this.waitFor('snapshot');
  }
  send(command: unknown): void { this.ws.send(JSON.stringify(command)); }
  proposals(): TicketProposal[] { return this.events.filter((e): e is Extract<ServerEvent, { type: 'ticket_proposal' }> => e.type === 'ticket_proposal').map(e => e.proposal); }
  async waitFor<T extends ServerEvent['type']>(type: T, predicate: (event: Extract<ServerEvent, { type: T }>) => boolean = () => true, ms = 3_000): Promise<Extract<ServerEvent, { type: T }>> {
    const started = Date.now();
    while (Date.now() - started < ms) {
      const found = this.events.find(e => e.type === type && predicate(e as Extract<ServerEvent, { type: T }>));
      if (found) return found as Extract<ServerEvent, { type: T }>;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for ${type}`);
  }
  close(): void { this.ws.close(); }
}

async function boot(options: { tavily?: boolean } = {}) {
  const providers = createFakeProviders();
  const fakeApi = createFakeArbioApi();
  const outboxDir = mkdtempSync(joinPath(tmpdir(), 'voice-e2e-outbox-'));
  dirs.push(outboxDir);
  const searchCalls: { query: string; options: unknown }[] = [];
  const services = createVoiceServices({
    api: createArbioApi({ baseUrl: 'http://arbio-api.test', intakeSecret: TEST_INTAKE_SECRET, fetch: fakeApi.fetch }),
    outboxDir,
    grantSecret: TEST_GRANT_SECRET,
    ...(options.tavily ? { tavilyApiKey: 'dummy-tavily-key' } : {}),
    concierge: {
      search: async (_config, query, opts): Promise<SourceReference[]> => {
        searchCalls.push({ query, options: opts });
        return [{ id: 'web-weather-1', title: 'Berlin weather', unitId: 'public-web', version: 'v1', excerpt: 'Light rain, 6°C.', kind: 'web', maySpeak: true, mayDisplay: true, url: 'https://weather.example.org/berlin' }];
      }
    },
    conversationDebounceMs: 20,
    transcriptWaitMs: 300,
    outboxBaseDelayMs: 20,
    outboxMaxDelayMs: 60
  });

  const live: { callbacks?: LiveCallbacks; config?: LiveConnectConfig; toolResponses: LiveSendToolResponseParameters[]; clientContent: LiveSendClientContentParameters[] } = { toolResponses: [], clientContent: [] };
  providers.connectVoice = (language, epoch, callbacks) => connectVoice(
    { googleApiKey: 'dummy-voice-key', liveModel: 'gemini-3.8-live', supervisorModel: 'gemini-3.5-flash', translationModel: 'gradium-s2s', publicBaseUrl: ORIGIN, ...(options.tavily ? { tavilyApiKey: 'dummy-tavily-key' } : {}) },
    language, epoch, callbacks,
    {
      connectLiveSession: async params => {
        live.callbacks = params.callbacks;
        live.config = params.config;
        return {
          sendRealtimeInput: () => undefined,
          sendClientContent: message => { live.clientContent.push(message); },
          sendToolResponse: response => { live.toolResponses.push(response); },
          close: () => undefined
        };
      }
    }
  );
  providers.supervisorResult = { action: 'wait', text: '', sourceIds: [], uncertainties: [] };
  const controller = new SessionController({ providers, context: services.context, persistence: new MemoryPersistence(), unitId: 'unassigned', webOrigin: ORIGIN });
  services.attach(controller);
  const app = createArbioStationServer({ controller, services, allowedOrigins: [ORIGIN], allowedHosts: RANGE_HOSTS });
  running.push(app);
  const port = await listenInTestRange(app.server);
  const json = { 'content-type': 'application/json', origin: ORIGIN };

  const session = async (language = 'en') => {
    const created = await (await fetch(`http://127.0.0.1:${port}/api/sessions`, { method: 'POST', headers: json, body: JSON.stringify({ guestToken: GUEST_TOKEN, language }) })).json() as GuestSessionCreated;
    const grant = signGrant({ sub: 'stf-anna', name: 'Anna Ops', sid: created.session.id, cid: created.session.id, aud: 'voice-operator', exp: Math.floor(Date.now() / 1000) + 600 }, TEST_GRANT_SECRET);
    const staff = await (await fetch(`http://127.0.0.1:${port}/api/sessions/${created.session.id}/operator`, { method: 'POST', headers: json, body: JSON.stringify({ grant }) })).json() as OperatorAccess;
    const guest = new WsClient(port, created.session.id);
    await guest.auth(created.tokens.guest);
    const operator = new WsClient(port, created.session.id);
    await operator.auth(staff.operatorToken);
    await controller.runtime(created.session.id).settled();
    await vi.waitFor(() => expect(live.callbacks).toBeDefined());
    return { id: created.session.id, guest, operator, staff };
  };

  let callSeq = 0;
  /** The model calls a tool; resolves with the parsed tool response. */
  const tool = async (name: string, args: Record<string, unknown>): Promise<{ status: string; message: string; data?: Record<string, unknown> } & Record<string, unknown>> => {
    const id = `call-${++callSeq}`;
    const before = live.toolResponses.length;
    live.callbacks!.onmessage(Object.assign(new LiveServerMessage(), { toolCall: { functionCalls: [{ id, name, args }] } }));
    await vi.waitFor(() => expect(live.toolResponses.length).toBeGreaterThan(before), { timeout: 5_000 });
    const response = live.toolResponses.slice(before).flatMap(r => r.functionResponses ?? []).find(r => r.id === id);
    return response?.response as never;
  };
  /** The guest says (types) something; it lands in the transcript like speech-to-text would. */
  const guestSays = async (sessionId: string, text: string, guest: WsClient) => {
    guest.send({ type: 'text', text, language: 'en' });
    await vi.waitFor(() => expect(controller.store.get(sessionId)!.transcript.some(item => item.text === text)).toBe(true));
  };
  const accepted = <T>(path: string): T[] => fakeApi.accepted.filter(a => a.path === path).map(a => a.body as T);
  const modelTexts = () => live.clientContent.flatMap(c => (Array.isArray(c.turns) ? c.turns : []).flatMap(t => (typeof t === 'object' && t && 'parts' in t ? (t.parts ?? []).map(p => p.text ?? '') : [])));

  return { controller, services, fakeApi, live, port, session, tool, guestSays, accepted, modelTexts, searchCalls };
}

describe('confirm before a ticket', () => {
  it('proposes, asks, and only the guest\'s tap sends it; the guest gets the real ticket id', async () => {
    const h = await boot();
    const s = await h.session();
    try {
      await h.guestSays(s.id, 'There is no hot water in the shower since this morning.', s.guest);
      const proposed = await h.tool('propose_ticket', { summary: 'No hot water in the shower since this morning.', guestSummary: 'No hot water in the shower', category: 'heating_hot_water', details: 'Shower only; kitchen tap untested.' });
      expect(proposed.status).toBe('ok');
      expect(proposed.message).toContain('NOT sent yet');
      expect(proposed.message).toContain('Shall I send this to the Arbio team?');
      const card = await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'awaiting_confirmation');
      expect(card.proposal).toMatchObject({ summary: 'No hot water in the shower', category: 'heating_hot_water', ticketId: null, retrying: false });
      await s.operator.waitFor('ticket_proposal');
      expect(h.accepted('/intake/guest-case')).toHaveLength(0);

      // Staff cannot answer for the guest.
      s.operator.send({ type: 'ticket_proposal_answer', proposalId: card.proposal.id, confirm: true });
      expect((await s.operator.waitFor('error', e => e.code === 'forbidden')).code).toBe('forbidden');
      expect(h.accepted('/intake/guest-case')).toHaveLength(0);

      s.guest.send({ type: 'ticket_proposal_answer', proposalId: card.proposal.id, confirm: true });
      const sent = await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'sent');
      expect(sent.proposal.ticketId).toBe('T-1001');
      expect(s.guest.proposals().map(p => p.status)).toEqual(['awaiting_confirmation', 'sending', 'sent']);

      const [body] = h.accepted<GuestCaseInput>('/intake/guest-case');
      expect(body).toMatchObject({ guestConfirmed: true, conversationId: s.id, reservationId: TEST_RESERVATION, unitId: TEST_UNIT, category: 'heating_hot_water', suggestedPriority: 'high', extractionId: `voice-${card.proposal.id}` });
      // The agent is told the real id (once) to say it.
      await vi.waitFor(() => expect(h.modelTexts().filter(text => text.includes('T-1001'))).toHaveLength(1));
      // A second tap does nothing more.
      s.guest.send({ type: 'ticket_proposal_answer', proposalId: card.proposal.id, confirm: true });
      await s.guest.waitFor('error', e => e.code === 'proposal_not_waiting');
      expect(h.accepted('/intake/guest-case')).toHaveLength(1);

      // Staff can read the transcript, linked to the ticket.
      await vi.waitFor(() => {
        const conversation = h.fakeApi.conversations.get(s.id);
        expect(conversation?.ticketIds).toEqual(['T-1001']);
        expect([...conversation!.allTurns.values()].map(turn => (turn as { text: string }).text)).toContain('There is no hot water in the shower since this morning.');
      });
    } finally { s.guest.close(); s.operator.close(); }
  });

  it('a spoken yes needs the guest\'s own words; a model alone cannot confirm; a no sends nothing', async () => {
    const h = await boot();
    const s = await h.session();
    try {
      await h.guestSays(s.id, 'The dishwasher is broken, it shows E24.', s.guest);
      await h.tool('propose_ticket', { summary: 'Dishwasher shows error E24 and does not drain.', category: 'equipment' });
      const refused = await h.tool('answer_ticket_proposal', { confirm: true });
      expect(refused.status).toBe('error');
      expect(refused.message).toContain('not clearly said yes');
      expect(h.accepted('/intake/guest-case')).toHaveLength(0);
      await h.guestSays(s.id, 'Yes please, send it.', s.guest);
      const answered = await h.tool('answer_ticket_proposal', { confirm: true });
      expect(answered.status).toBe('ok');
      expect(answered.message).toContain('sending it now');
      await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'sent' && e.proposal.ticketId === 'T-1001');

      await h.guestSays(s.id, 'Also the balcony door squeaks a bit.', s.guest);
      const second = await h.tool('propose_ticket', { summary: 'Balcony door squeaks.', category: 'equipment' });
      await h.guestSays(s.id, 'No, never mind, that is fine.', s.guest);
      await h.tool('answer_ticket_proposal', { confirm: false, proposalId: (second.data as { proposalId: string }).proposalId });
      await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'declined');
      expect(h.accepted('/intake/guest-case')).toHaveLength(1);
    } finally { s.guest.close(); s.operator.close(); }
  });

  it('never turns concierge chatter into a proposal, and drops a request the guest did not make', async () => {
    const h = await boot();
    const s = await h.session();
    try {
      await h.guestSays(s.id, 'Is there a hotel bar nearby with good cocktails? And what is the weather tomorrow?', s.guest);
      const chatter = await h.tool('propose_ticket', { summary: 'Guest wants a recommendation for a bar and the weather.', category: 'other' });
      expect(chatter.status).toBe('error');
      expect(s.guest.proposals()).toHaveLength(0);
      await h.guestSays(s.id, 'Also the heating is cold in the bedroom.', s.guest);
      const withHotel = await h.tool('propose_ticket', { summary: 'Bedroom radiator is cold.', category: 'heating_hot_water', request: 'hotel' });
      expect(withHotel.status).toBe('ok');
      expect(withHotel.message).toContain('did not ask for "hotel"');
      const card = await s.guest.waitFor('ticket_proposal');
      s.guest.send({ type: 'ticket_proposal_answer', proposalId: card.proposal.id, confirm: true });
      await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'sent');
      expect(h.accepted<GuestCaseInput>('/intake/guest-case')[0]?.guestRequests).toEqual([]);
      expect(h.accepted('/intake/intent')).toHaveLength(0);
    } finally { s.guest.close(); s.operator.close(); }
  });

  it('sends a stay request the guest asked for as an API intent', async () => {
    const h = await boot();
    const s = await h.session();
    try {
      await h.guestSays(s.id, 'Could we have a late check-out on Sunday, around 1 pm?', s.guest);
      await h.tool('propose_ticket', { summary: 'Late check-out on Sunday at 13:00.', category: 'stay_change', request: 'late_checkout', requestedTime: '13:00' });
      const card = await s.guest.waitFor('ticket_proposal');
      s.guest.send({ type: 'ticket_proposal_answer', proposalId: card.proposal.id, confirm: true });
      const sent = await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'sent');
      expect(sent.proposal.ticketId).toBeNull();
      expect(h.accepted<IntentInput>('/intake/intent')[0]).toMatchObject({ kind: 'guest_requests_late_checkout', channel: 'voice', conversationId: s.id, reservationId: TEST_RESERVATION, details: { requestedTime: '13:00' } });
      expect(h.accepted('/intake/guest-case')).toHaveLength(0);
    } finally { s.guest.close(); s.operator.close(); }
  });

  it('keeps a confirmed report when the API is down, says so honestly, and delivers it when the API is back', async () => {
    const h = await boot();
    const s = await h.session();
    try {
      await h.guestSays(s.id, 'Water is leaking under the kitchen sink!', s.guest);
      await h.tool('propose_ticket', { summary: 'Water leaking under the kitchen sink.', category: 'water', urgent: true });
      const card = await s.guest.waitFor('ticket_proposal');
      h.fakeApi.down = true;
      s.guest.send({ type: 'ticket_proposal_answer', proposalId: card.proposal.id, confirm: true });
      const failed = await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'failed');
      expect(failed.proposal).toMatchObject({ retrying: true, ticketId: null });
      await vi.waitFor(() => expect(h.modelTexts().some(text => text.includes('has not reached the Arbio team yet'))).toBe(true));
      expect(h.services.outbox.size()).toBeGreaterThanOrEqual(1);
      await new Promise(resolve => setTimeout(resolve, 150));
      // Said once, not on every retry.
      expect(h.modelTexts().filter(text => text.includes('has not reached the Arbio team yet'))).toHaveLength(1);
      h.fakeApi.down = false;
      const sent = await s.guest.waitFor('ticket_proposal', e => e.proposal.status === 'sent', 5_000);
      expect(sent.proposal.ticketId).toBe('T-1001');
      expect(h.accepted<GuestCaseInput>('/intake/guest-case')).toHaveLength(1);
      expect(h.accepted<GuestCaseInput>('/intake/guest-case')[0]).toMatchObject({ suggestedPriority: 'urgent', guestConfirmed: true });
      await vi.waitFor(() => expect(h.modelTexts().some(text => text.includes('T-1001'))).toBe(true));
    } finally { s.guest.close(); s.operator.close(); }
  });
});

describe('what reaches Gemini and the API', () => {
  it('declares the stay tools, asks for session resumption, and answers stay times in the unit\'s time zone', async () => {
    const h = await boot();
    const s = await h.session('it');
    try {
      const names = h.live.config?.tools?.flatMap(t => ('functionDeclarations' in t ? t.functionDeclarations ?? [] : [])).map(d => d.name);
      expect(names).toEqual(['get_unit_context', 'get_stay_status', 'get_ticket_status', 'propose_ticket', 'answer_ticket_proposal']);
      expect(h.live.config?.sessionResumption).toEqual({});
      const stay = await h.tool('get_stay_status', {});
      expect(stay.status).toBe('ok');
      expect(stay.data).toMatchObject({ timeZone: 'Europe/Berlin', stay: { checkOut: '2026-11-30', checkOutTime: '11:00' } });
      expect(JSON.stringify(stay)).not.toContain('+01:00');
      const tickets = await h.tool('get_ticket_status', {});
      expect(tickets.message).toContain('no open issues');
    } finally { s.guest.close(); s.operator.close(); }
  });

  it('never gives Gemini a door or key-box code, and the Wi-Fi only after the guest asked', async () => {
    const h = await boot();
    const s = await h.session();
    try {
      await h.guestSays(s.id, 'How do I get into the building?', s.guest);
      const arrival = await h.tool('get_unit_context', { query: 'key box and check-in steps' });
      const arrivalText = JSON.stringify(arrival);
      expect(arrival.status).toBe('ok');
      expect(arrivalText).toContain('courtyard gate');
      expect(arrivalText).not.toContain(DOOR_CODE);
      expect(arrivalText).toContain('code withheld');

      const unasked = await h.tool('get_unit_context', { query: 'wifi password' });
      expect(JSON.stringify(unasked)).not.toContain(WIFI_PASSWORD);
      await h.guestSays(s.id, 'What is the Wi-Fi password?', s.guest);
      const asked = await h.tool('get_unit_context', { query: 'wifi password' });
      expect(JSON.stringify(asked)).toContain(WIFI_PASSWORD);

      // get_house_context (repository path) withholds the code inside guide text too.
      const guide = await h.services.tools.search('key box', TEST_UNIT, s.id);
      expect(guide.length).toBeGreaterThan(0);
      expect(JSON.stringify(guide)).not.toContain(DOOR_CODE);

      // The guest says the code and the Wi-Fi password aloud: the API transcript never has either.
      await h.guestSays(s.id, `The keypad code ${DOOR_CODE} does not work, and is the wifi ${WIFI_PASSWORD}?`, s.guest);
      await vi.waitFor(() => {
        const turns = [...(h.fakeApi.conversations.get(s.id)?.allTurns.values() ?? [])].map(turn => (turn as { text: string }).text);
        expect(turns.some(text => text.includes('does not work'))).toBe(true);
      });
      const stored = JSON.stringify([...h.fakeApi.accepted.map(a => a.body)]);
      expect(stored).not.toContain(DOOR_CODE);
      expect(stored).not.toContain(WIFI_PASSWORD);
      // Nor anything the model was sent as text (typed turns pass the model guard).
      expect(h.modelTexts().join(' ')).not.toContain(DOOR_CODE);
    } finally { s.guest.close(); s.operator.close(); }
  });

  it('pushes the conversation at start, as turns arrive, and at the end with a summary', async () => {
    const h = await boot();
    const s = await h.session();
    try {
      await vi.waitFor(() => expect(h.fakeApi.conversations.get(s.id)?.status).toBe('active'));
      const first = h.accepted<ConversationUpsert>('/intake/conversations')[0]!;
      expect(first).toMatchObject({ schemaVersion: 1, conversationId: s.id, voiceSessionId: s.id, channel: 'voice', reservationId: TEST_RESERVATION, unitId: TEST_UNIT, turns: [], handledBy: { kind: 'ai' } });
      await h.guestSays(s.id, 'Hello, the bedroom lamp flickers.', s.guest);
      await vi.waitFor(() => expect(h.fakeApi.conversations.get(s.id)?.allTurns.size).toBe(1));
      // Take over: the staff member's name is on the conversation.
      const mode = await fetch(`http://127.0.0.1:${h.port}/api/sessions/${s.id}/mode`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, authorization: `Bearer ${s.staff.operatorToken}` }, body: '{"mode":"direct"}' });
      expect(mode.status).toBe(200);
      await vi.waitFor(() => expect(h.fakeApi.conversations.get(s.id)?.handledBy).toEqual({ kind: 'staff', staffId: 'stf-anna', name: 'Anna Ops' }));
      await h.controller.end(s.id, 'guest', 'done');
      await vi.waitFor(() => expect(h.fakeApi.conversations.get(s.id)?.status).toBe('ended'));
      const last = h.fakeApi.conversations.get(s.id)!;
      expect(last.summary).toContain('Nothing was sent to the team');
      expect(last.endedAt).not.toBeNull();
      // Append-only: each turn was sent once per acknowledged id.
      const sentIds = h.accepted<ConversationUpsert>('/intake/conversations').flatMap(u => u.turns.map(t => t.id));
      expect(new Set(sentIds).size).toBe(sentIds.length);
    } finally { s.guest.close(); s.operator.close(); }
  });

  it('anchors web searches to the guest\'s own city without staff data or private tokens', async () => {
    const h = await boot({ tavily: true });
    const s = await h.session();
    try {
      const names = h.live.config?.tools?.flatMap(t => ('functionDeclarations' in t ? t.functionDeclarations ?? [] : [])).map(d => d.name);
      expect(names).toEqual(expect.arrayContaining(['search_public_web', 'inspect_public_page', 'pin_guest_card']));
      const result = await h.tool('search_public_web', { query: `weather tomorrow for booking ${TEST_RESERVATION}`, category: 'weather' });
      expect(result.status).toBe('ok');
      expect(h.searchCalls[0]!.query).toContain('Berlin');
      expect(h.searchCalls[0]!.query).not.toContain(TEST_RESERVATION);
      expect(h.searchCalls[0]!.query).not.toMatch(/\b12\b/);
      expect(h.searchCalls[0]!.options).toMatchObject({ country: 'germany', timeRange: 'day' });
      expect(JSON.stringify(result)).not.toMatch(/children|pets|trip purpose/i);
      await s.guest.waitFor('snapshot', e => e.session.cards.some(card => card.category === 'weather'));
    } finally { s.guest.close(); s.operator.close(); }
  });
});
