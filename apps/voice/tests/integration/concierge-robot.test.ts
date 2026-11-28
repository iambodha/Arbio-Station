import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  LiveServerMessage,
  type LiveCallbacks,
  type LiveConnectConfig,
  type LiveSendToolResponseParameters
} from '@google/genai';
import type { ServerEvent, SessionCreated, SourceReference } from '@arbio-station/voice-protocol';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeContext, createFakeProviders } from '../../packages/core/src/testing/fakes';
import { connectVoice } from '../../packages/providers/src/voice';
import { createArbioStationServer, type ArbioStationServer } from '../../apps/server/src/app';
import { createV2TOrchestrator } from '../../apps/server/src/v2t';
import { decodeServerEventFrame } from '@arbio-station/voice-client/lib/protocol';

const ORIGIN = 'http://localhost:5173';
const LINDENHOF_LOFT_31 = 'unt-a80ad179fd0b';
const ANNA_RESERVATION = 'rsv-3eeb36b503f1';
const HOFGARTEN_VIENNA_UNIT = 'unt-a3bd2dc97b50';

const running: ArbioStationServer[] = [];
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.close();
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const addr = probe.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

class WsClient {
  readonly events: ServerEvent[] = [];
  readonly rawFrames: string[] = [];
  readonly ws: WebSocket;
  private readonly opened: Promise<void>;

  constructor(port: number, sessionId: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/api/sessions/${sessionId}/socket`, {
      headers: { origin: ORIGIN }
    });
    this.ws.on('message', (data) => {
      const raw = (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)).toString('utf8');
      this.rawFrames.push(raw);
      const decoded = decodeServerEventFrame(raw);
      if (decoded) this.events.push(decoded);
    });
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  async auth(token: string): Promise<void> {
    await this.opened;
    this.ws.send(JSON.stringify({ type: 'authenticate', token }));
    await this.waitFor('snapshot');
  }

  async waitFor<T extends ServerEvent['type']>(
    type: T,
    predicate: (event: Extract<ServerEvent, { type: T }>) => boolean = () => true,
    timeoutMs = 2_500
  ): Promise<Extract<ServerEvent, { type: T }>> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = this.events.find(
        (e) => e.type === type && predicate(e as Extract<ServerEvent, { type: T }>)
      );
      if (found) return found as Extract<ServerEvent, { type: T }>;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for WebSocket event "${type}"`);
  }

  close(): void {
    this.ws.close();
  }
}

async function bootConciergeHarness() {
  const providers = createFakeProviders();
  const baseContext = createFakeContext();

  const searchCalls: Array<{ query: string; options: unknown }> = [];
  const extractCalls: Array<{ url: string; options: unknown }> = [];

  const tavilySearchMock = vi.fn(async (_cfg: { apiKey: string }, query: string, opts?: unknown): Promise<SourceReference[]> => {
    searchCalls.push({ query, options: opts });
    if (/weather|temperature/i.test(query)) {
      return [
        {
          id: 'tavily-weather-berlin-01',
          title: 'Prenzlauer Berg Berlin Weather Today',
          unitId: 'public-web',
          version: 'tavily-fast-v1',
          excerpt: 'Currently 4°C in Berlin Prenzlauer Berg with light evening mist.',
          kind: 'web',
          maySpeak: true,
          mayDisplay: true,
          url: 'https://weather.example.org/berlin-10437'
        }
      ];
    }
    return [
      {
        id: 'tavily-cafe-kollwitz-01',
        title: 'Kollwitz Brunch Café',
        unitId: 'public-web',
        version: 'tavily-fast-v1',
        excerpt: 'Warm neighborhood café in Prenzlauer Berg serving fresh pastries and brunch.',
        kind: 'web',
        maySpeak: true,
        mayDisplay: true,
        url: 'https://kollwitz-cafe.example.org/menu'
      }
    ];
  });

  const tavilyExtractMock = vi.fn(async (_cfg: { apiKey: string }, rawUrl: string, opts?: unknown): Promise<SourceReference[]> => {
    extractCalls.push({ url: rawUrl, options: opts });
    return [
      {
        id: 'tavily-ext-kollwitz-01',
        title: 'Kollwitz Brunch Café — Menu & Hours',
        unitId: 'public-web',
        version: 'tavily-extract-v1',
        excerpt: 'Open Sat–Sun 08:00–17:00. Kids pancakes and oat flat white on the menu.',
        kind: 'web',
        maySpeak: true,
        mayDisplay: true,
        url: rawUrl
      }
    ];
  });

  const v2t = createV2TOrchestrator({
    allowLiveTriage: false,
    autoTriageEnabled: false,
    providerConfig: {
      liveModel: 'gemini-3.8-live',
      supervisorModel: 'gemini-3.5-flash',
      translationModel: 'gradium-s2s',
      publicBaseUrl: 'http://127.0.0.1:3001',
      tavilyApiKey: 'dummy-tavily-key'
    },
    repository: baseContext.repository,
    tavilySearchImpl: tavilySearchMock,
    tavilyExtractImpl: tavilyExtractMock
  });

  const context = {
    ...baseContext,
    executeVoiceTool: (input: Parameters<typeof v2t.executeVoiceTool>[0]) => v2t.executeVoiceTool(input)
  };

  let wireCallbacks: LiveCallbacks | undefined;
  let liveConfig: LiveConnectConfig | undefined;
  const toolResponses: LiveSendToolResponseParameters[] = [];

  providers.connectVoice = (language, epoch, callbacks) =>
    connectVoice(
      {
        googleApiKey: 'dummy-voice-key',
        liveModel: 'gemini-3.8-live',
        supervisorModel: 'gemini-3.5-flash',
        translationModel: 'gradium-s2s',
        publicBaseUrl: 'http://127.0.0.1:3001',
        tavilyApiKey: 'dummy-tavily-key'
      },
      language,
      epoch,
      callbacks,
      {
        connectLiveSession: async (params) => {
          wireCallbacks = params.callbacks;
          liveConfig = params.config;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (resp) => toolResponses.push(resp),
            close: () => undefined
          };
        }
      }
    );

  const controller = new SessionController({
    providers,
    context,
    persistence: new MemoryPersistence(),
    unitId: LINDENHOF_LOFT_31,
    webOrigin: ORIGIN
  });

  const port = await freePort();
  const app = createArbioStationServer({
    controller,
    allowedOrigins: [ORIGIN],
    allowedHosts: [`127.0.0.1:${port}`],
    v2t
  });
  v2t.setBroadcasters({
    onDraftChanged: (sid, draft) => app.hub.caseDraft(sid, draft),
    onTicketStatusChanged: (sid, tickets) => app.hub.ticketStatus(sid, tickets),
    onTraceStep: (sid, step) => app.hub.trace(sid, step)
  });
  running.push(app);
  await new Promise<void>((resolve) => app.server.listen(port, '127.0.0.1', () => resolve()));

  const createSession = async (body: object): Promise<SessionCreated> => {
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify(body)
    });
    expect(res.status).toBe(201);
    return res.json() as Promise<SessionCreated>;
  };

  const emitToolCall = (id: string, name: string, args: Record<string, unknown>) => {
    wireCallbacks?.onmessage(
      Object.assign(new LiveServerMessage(), {
        toolCall: { functionCalls: [{ id, name, args }] }
      })
    );
  };

  return {
    v2t,
    controller,
    port,
    searchCalls,
    extractCalls,
    toolResponses,
    liveConfig: () => liveConfig,
    createSession,
    emitToolCall
  };
}

describe('location-aware Tavily concierge & small robot actions', () => {
  it('enriches weather & local queries with apartment neighborhood/country, strips PII, and pushes live companion cards over WebSocket', async () => {
    const h = await bootConciergeHarness();
    const created = await h.createSession({
      language: 'en',
      humanLanguage: 'de',
      unitId: LINDENHOF_LOFT_31,
      reservationId: ANNA_RESERVATION
    });

    const guestWs = new WsClient(h.port, created.session.id);
    const operatorWs = new WsClient(h.port, created.session.id);
    try {
      await guestWs.auth(created.tokens.guest);
      await operatorWs.auth(created.tokens.operator);
      await h.controller.runtime(created.session.id).settled();

      const declaredTools = h.liveConfig()?.tools?.flatMap((t) => ('functionDeclarations' in t ? t.functionDeclarations ?? [] : [])).map((d) => d.name) ?? [];
      expect(declaredTools).toEqual(
        expect.arrayContaining([
          'search_public_web',
          'inspect_public_page',
          'pin_guest_card',
          'request_stay_action'
        ])
      );

      // 1. Weather lookup with accidental reservation ID in query -> scrubbed + geo-enriched to Prenzlauer Berg 10437 Berlin
      h.emitToolCall('call-weather-1', 'search_public_web', {
        query: `temperature outside today for ${ANNA_RESERVATION}`,
        category: 'weather'
      });

      await vi.waitFor(() => expect(h.toolResponses).toHaveLength(1));
      expect(h.searchCalls).toHaveLength(1);
      expect(h.searchCalls[0]?.query).toContain('Prenzlauer Berg 10437 Berlin');
      expect(h.searchCalls[0]?.query).not.toContain(ANNA_RESERVATION);
      expect(h.searchCalls[0]?.options).toMatchObject({
        searchDepth: 'fast',
        country: 'germany',
        timeRange: 'day'
      });

      // Guest WebSocket receives updated snapshot with live Weather companion card & external URL
      const weatherSnap = await guestWs.waitFor(
        'snapshot',
        (ev) => ev.session.cards.some((c) => c.category === 'weather' && c.url === 'https://weather.example.org/berlin-10437')
      );
      expect(weatherSnap.session.cards[0]?.title).toContain('Weather · Prenzlauer Berg');

      // Operator WebSocket receives live Tavily trace step
      await operatorWs.waitFor(
        'trace',
        (ev) => ev.step.provider === 'tavily-fast-search' && ev.step.status === 'ok'
      );

      // 2. Follow-up inspect_public_page + pin_guest_card mini-itinerary
      h.emitToolCall('call-inspect-1', 'inspect_public_page', {
        url: 'https://kollwitz-cafe.example.org/menu',
        focus: 'kids menu and weekend opening hours'
      });
      await vi.waitFor(() => expect(h.toolResponses).toHaveLength(2));
      expect(h.extractCalls[0]).toMatchObject({
        url: 'https://kollwitz-cafe.example.org/menu',
        options: expect.objectContaining({ focusQuery: 'kids menu and weekend opening hours' })
      });

      h.emitToolCall('call-pin-1', 'pin_guest_card', {
        title: 'Your Saturday Afternoon Plan',
        body: 'Cozy Prenzlauer Berg walk tailored for 4°C weather.',
        category: 'itinerary',
        items: [
          '14:00 Hot chocolate & pastries at Kollwitz Brunch Café',
          '15:30 Stroll around Kollwitzplatz & Mauerpark',
          '17:30 Warm dinner two blocks from Lindenhof'
        ],
        url: 'https://kollwitz-cafe.example.org/menu'
      });
      await vi.waitFor(() => expect(h.toolResponses).toHaveLength(3));

      const planSnap = await guestWs.waitFor(
        'snapshot',
        (ev) => ev.session.cards.some((c) => c.category === 'itinerary' && c.title === 'Your Saturday Afternoon Plan')
      );
      const pinned = planSnap.session.cards.find((c) => c.category === 'itinerary');
      expect(pinned?.items).toHaveLength(3);
    } finally {
      guestWs.close();
      operatorWs.close();
      await h.controller.shutdown();
    }
  });

  it('adapts geo-context automatically for Vienna units (Margareten 1050 Wien, country=austria)', async () => {
    const h = await bootConciergeHarness();
    const res = await h.v2t.executeVoiceTool({
      sessionId: 'ses_vienna_concierge',
      unitId: HOFGARTEN_VIENNA_UNIT,
      request: {
        id: 'call-vie-1',
        name: 'search_public_web',
        args: { query: 'traditional coffeehouse nearby' }
      }
    });

    expect(res.status).toBe('ok');
    expect(h.searchCalls[0]?.query).toContain('Margareten 1050 Wien');
    expect(h.searchCalls[0]?.options).toMatchObject({
      searchDepth: 'fast',
      country: 'austria'
    });
  });

  it('executes stay actions end-to-end (feasibility check + real Arbio ticket + guest screen confirmation card)', async () => {
    const h = await bootConciergeHarness();
    const created = await h.createSession({
      language: 'en',
      humanLanguage: 'de',
      unitId: LINDENHOF_LOFT_31,
      reservationId: ANNA_RESERVATION
    });

    const guestWs = new WsClient(h.port, created.session.id);
    try {
      await guestWs.auth(created.tokens.guest);
      await h.controller.runtime(created.session.id).settled();

      h.emitToolCall('call-action-1', 'request_stay_action', {
        actionType: 'late_checkout',
        details: 'Guest asked to check out at 13:30 due to afternoon train.',
        preferredTime: '13:30',
        submitNow: true
      });

      await vi.waitFor(() => expect(h.toolResponses).toHaveLength(1));
      const rawFnResps = h.toolResponses[0]?.functionResponses;
      const firstFnResp = Array.isArray(rawFnResps) ? rawFnResps[0] : rawFnResps;
      const fnResp = firstFnResp?.response as Record<string, unknown>;
      expect(fnResp?.['status']).toBe('ok');
      const data = fnResp?.['data'] as Record<string, unknown>;
      expect(data?.['submitted']).toBe(true);
      expect(typeof data?.['ticketId']).toBe('string');

      // Guest receives both live ticket_status event AND pinned Robot Action card
      const ticketEv = await guestWs.waitFor('ticket_status', (ev) => ev.tickets.length > 0);
      expect(ticketEv.tickets[0]?.title).toContain('Reservation request');

      const actionSnap = await guestWs.waitFor(
        'snapshot',
        (ev) => ev.session.cards.some((c) => c.category === 'action')
      );
      const actionCard = actionSnap.session.cards.find((c) => c.category === 'action');
      expect(actionCard?.title).toContain('Late Check-Out Request');
    } finally {
      guestWs.close();
      await h.controller.shutdown();
    }
  });
});
