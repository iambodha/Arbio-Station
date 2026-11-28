import { request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  LiveServerMessage,
  type LiveCallbacks,
  type LiveConnectConfig,
  type LiveSendToolResponseParameters
} from '@google/genai';
import {
  executionTraceStepSchema,
  type CaseDraftSnapshot,
  type ExecutionTraceStep,
  type GuestTicketStatusView,
  type KbUpdateDraft,
  type ParentTicket,
  type ProactiveSignal,
  type ServerEvent,
  type SessionCreated,
  type VoiceConnection,
  type VoiceToolResult
} from '@arbio-station/voice-contracts';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeContext, createFakeProviders, DEMO_UNIT } from '../../packages/core/src/testing/fakes';
import { connectVoice } from '../../packages/providers/src/voice';
import { createArbioStationServer, type ArbioStationServer } from '../../apps/server/src/app';
import { loadServerConfig, providerConfigFrom } from '../../apps/server/src/config';
import { SessionRecorder } from '../../apps/server/src/recorder';
import { createV2TOrchestrator } from '../../apps/server/src/v2t';

const ORIGIN = 'http://localhost:5173';
const LINDENHOF_LOFT_31 = 'unt-a80ad179fd0b';
const ANNA_RESERVATION = 'rsv-3eeb36b503f1';

// Minimal valid 1x1 PNG bytes (magic header 89 50 4E 47 0D 0A 1A 0A)
const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82
]);

const running: ArbioStationServer[] = [];
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.close();
  }
});

class WsClient {
  readonly events: ServerEvent[] = [];
  readonly ws: WebSocket;
  private readonly opened: Promise<void>;

  constructor(port: number, sessionId: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/api/sessions/${sessionId}/socket`, {
      headers: { origin: ORIGIN }
    });
    this.ws.on('message', (data) => {
      const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      this.events.push(JSON.parse(raw.toString('utf8')) as ServerEvent);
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

async function bootServer(options: { wireLiveVoice?: boolean } = {}) {
  const providers = createFakeProviders();
  const baseContext = createFakeContext();
  const v2t = createV2TOrchestrator({
    allowLiveTriage: false,
    repository: baseContext.repository
  });
  const context = {
    ...baseContext,
    executeVoiceTool: (input: Parameters<typeof v2t.executeVoiceTool>[0]) =>
      v2t.executeVoiceTool(input)
  };

  let wireCallbacks: LiveCallbacks | undefined;
  let liveConfig: LiveConnectConfig | undefined;
  const liveToolResponses: LiveSendToolResponseParameters[] = [];

  if (options.wireLiveVoice) {
    providers.connectVoice = (language, epoch, callbacks) =>
      connectVoice(
        {
          googleApiKey: 'dummy-v2t-voice-key',
          liveModel: 'gemini-3.8-live',
          supervisorModel: 'gemini-3.5-flash',
          translationModel: 'gradium-s2s',
          publicBaseUrl: 'http://127.0.0.1:3001'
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
              sendToolResponse: (res) => liveToolResponses.push(res),
              close: () => undefined
            };
          }
        }
      );
  }

  const port = await freePort();
  const controller = new SessionController({
    providers,
    context,
    persistence: new MemoryPersistence(),
    unitId: DEMO_UNIT,
    webOrigin: ORIGIN
  });

  const app = createArbioStationServer({
    controller,
    allowedOrigins: [ORIGIN],
    allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
    v2t
  });
  running.push(app);
  await new Promise<void>((resolve) => {
    app.server.listen(port, '127.0.0.1', () => resolve());
  });

  const base = `http://127.0.0.1:${port}`;
  const api = (path: string, init: RequestInit & { token?: string; sessionId?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.token) headers.set('authorization', `Bearer ${init.token}`);
    if (init.sessionId) headers.set('x-session-id', init.sessionId);
    return fetch(`${base}${path}`, { ...init, headers });
  };

  return {
    port,
    base,
    api,
    app,
    v2t,
    liveConfig: () => liveConfig,
    liveToolResponses,
    emitToolCalls: (functionCalls: Array<{ id: string; name: string; args?: Record<string, unknown> }>) => {
      wireCallbacks?.onmessage(
        Object.assign(new LiveServerMessage(), {
          toolCall: { functionCalls }
        })
      );
    }
  };
}

describe('Voice-to-Ticket end-to-end integration', () => {
  it('runs the full Lindenhof Loft 31 heating F.28 workflow with strict guest/staff disclosure boundaries, 1-click unblock, proactive scan, replay, and operator KB approval', async () => {
    const { api, port } = await bootServer();

    // 1. GET /api/units lists Lindenhof Loft 31 and real Arbio units (+ kastanienhof-3b alias)
    //    without exposing guest reservation IDs, guest names, or internal situation IDs.
    const unitsRes = await api('/api/units');
    expect(unitsRes.status).toBe(200);
    const unitsBody = (await unitsRes.json()) as {
      units: Array<Record<string, unknown> & { unitId: string; name: string; city: string }>;
    };
    const loft31 = unitsBody.units.find((u) => u.unitId === LINDENHOF_LOFT_31);
    expect(loft31).toBeDefined();
    expect(loft31?.name).toContain('Lindenhof');
    expect(loft31?.city).toBe('Berlin');
    expect(unitsBody.units.some((u) => u.unitId === 'kastanienhof-3b')).toBe(true);
    expect(unitsBody.units.length).toBeGreaterThanOrEqual(8);
    for (const unit of unitsBody.units) {
      expect(unit).not.toHaveProperty('activeReservationId');
      expect(unit).not.toHaveProperty('activeGuestFirstName');
      expect(unit).not.toHaveProperty('situationIds');
    }

    // 2. POST /api/sessions scoped to Lindenhof Loft 31 + Anna's reservation
    const sessionRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        unitId: LINDENHOF_LOFT_31,
        reservationId: ANNA_RESERVATION,
        language: 'en',
        humanLanguage: 'de'
      })
    });
    expect(sessionRes.status).toBe(201);
    const created = (await sessionRes.json()) as SessionCreated;
    expect(created.session.unitId).toBe(LINDENHOF_LOFT_31);
    expect(created.session.reservationId).toBe(ANNA_RESERVATION);

    const { id: sessionId } = created.session;
    const { guest: guestToken, human: humanToken, operator: operatorToken } = created.tokens;

    // Connect guest & operator WebSockets to verify live case_draft & ticket_status fan-out
    const guestWs = new WsClient(port, sessionId);
    const operatorWs = new WsClient(port, sessionId);
    await guestWs.auth(guestToken);
    await operatorWs.auth(operatorToken);

    try {
      // 3a. Guest updates case draft & uploads a valid photo (and invalid magic-byte photo is rejected)
      const draftUpdateRes = await api(`/api/sessions/${sessionId}/case-draft`, {
        method: 'POST',
        token: guestToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          summary:
            'No heating and no hot water since last night. Vaillant gas boiler shows error F.28. Apartment is 15 degrees and we have our two year old toddler with us.',
          category: 'heating-hot-water',
          facts: [
            { key: 'errorCode', value: 'F.28' },
            { key: 'temperature', value: '15 C' },
            { key: 'vulnerableGuest', value: 'two year old son' }
          ],
          attemptedSteps: ['Pressed boiler reset button once; F.28 returned'],
          readyToSubmit: true
        })
      });
      expect(draftUpdateRes.status).toBe(200);
      const draftUpdateBody = (await draftUpdateRes.json()) as { draft: CaseDraftSnapshot };
      expect(draftUpdateBody.draft.conflictWarnings).toEqual([]);
      expect(draftUpdateBody.draft.buildingOccupancy).toBeUndefined();
      expect(draftUpdateBody.draft.status).toBe('ready-for-review');

      // Live WS broadcast reached guest sanitized and operator with full details
      const guestDraftEvt = await guestWs.waitFor(
        'case_draft',
        (e) => e.draft.status === 'ready-for-review'
      );
      expect(guestDraftEvt.draft.conflictWarnings).toEqual([]);
      expect(guestDraftEvt.draft.buildingOccupancy).toBeUndefined();

      const badPhotoForm = new FormData();
      badPhotoForm.set('caption', 'Not really a png');
      badPhotoForm.set('file', new Blob(['not-a-png-header'], { type: 'image/png' }), 'fake.png');
      const badPhotoRes = await api(`/api/sessions/${sessionId}/case-photo`, {
        method: 'POST',
        token: guestToken,
        headers: { origin: ORIGIN },
        body: badPhotoForm
      });
      expect(badPhotoRes.status).toBe(400);

      const validPhotoForm = new FormData();
      validPhotoForm.set('caption', 'Vaillant boiler display showing F.28');
      validPhotoForm.set('file', new Blob([VALID_PNG_BYTES], { type: 'image/png' }), 'boiler.png');
      const photoRes = await api(`/api/sessions/${sessionId}/case-photo`, {
        method: 'POST',
        token: guestToken,
        headers: { origin: ORIGIN },
        body: validPhotoForm
      });
      expect(photoRes.status).toBe(201);
      const photoBody = (await photoRes.json()) as {
        draft: CaseDraftSnapshot;
        photo: { id: string; caption: string; aiObservation?: string };
      };
      // Guest MUST NOT receive aiObservation
      expect(photoBody.photo.aiObservation).toBeUndefined();
      expect(photoBody.draft.photos[0]?.aiObservation).toBeUndefined();

      // 3b. Guest submits case -> receives ONLY guestTicket & sanitized draft (ZERO staff leaks!)
      const submitRes = await api(`/api/sessions/${sessionId}/case-submit`, {
        method: 'POST',
        token: guestToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({})
      });
      expect(submitRes.status).toBe(201);
      const submitText = await submitRes.text();
      const submitBody = JSON.parse(submitText) as {
        draft: CaseDraftSnapshot;
        guestTicket: GuestTicketStatusView;
        ticket?: unknown;
      };

      expect(submitBody.ticket).toBeUndefined();
      expect(submitBody.guestTicket).toBeDefined();
      expect(submitBody.guestTicket.ticketId).toMatch(/^tkt_/);
      expect(submitBody.draft.status).toBe('submitted');
      expect(submitBody.draft.urgency).toBeUndefined();
      expect(submitBody.draft.conflictWarnings).toEqual([]);
      expect(submitBody.draft.buildingOccupancy).toBeUndefined();
      expect(submitBody.draft.photos[0]?.aiObservation).toBeUndefined();
      expect(submitText).not.toMatch(/Frau\s+Wei(?:ß|ss)/i);
      expect(submitText).not.toMatch(/300\s*EUR/i);
      expect(submitText).not.toMatch(/4[.,]380/);
      expect(submitText).not.toContain('building-full-no-relocation');
      expect(submitText).not.toContain('kontakt@lindenhof-grundbesitz.example');

      // Live WS ticket_status broadcast reached guest
      const wsTicketEvt = await guestWs.waitFor(
        'ticket_status',
        (e) => e.tickets.some((t) => t.ticketId === submitBody.guestTicket.ticketId)
      );
      expect(wsTicketEvt.tickets[0]?.visibleEvents.every((ev) => ev.guestVisible === true)).toBe(true);

      // 4. Guest trying staff-only routes gets 403 forbidden (and unauthenticated gets 401)
      expect((await api('/api/tickets')).status).toBe(401);
      expect((await api('/api/tickets', { token: guestToken })).status).toBe(403);
      expect(
        (await api('/api/proactive/scan', { method: 'POST', token: guestToken, headers: { origin: ORIGIN } })).status
      ).toBe(403);
      expect(
        (
          await api('/api/kb-drafts/kbd_fake/approve', {
            method: 'POST',
            token: guestToken,
            headers: { origin: ORIGIN }
          })
        ).status
      ).toBe(403);

      // 5. Staff (human Lena & operator) calls GET /api/tickets -> Parent Ticket has buildingFullNoRelocation === true,
      //    and owner-relations Baby Ticket blocking maintenance Baby Ticket!
      const staffTicketsRes = await api('/api/tickets', { token: humanToken });
      expect(staffTicketsRes.status).toBe(200);
      const staffTicketsBody = (await staffTicketsRes.json()) as {
        tickets: ParentTicket[];
        kbDrafts: KbUpdateDraft[];
      };
      expect(staffTicketsBody.tickets).toHaveLength(1);
      const parentTicket = staffTicketsBody.tickets[0]!;
      expect(parentTicket.id).toBe(submitBody.guestTicket.ticketId);
      expect(parentTicket.team).toBe('guest-support');
      expect(parentTicket.buildingOccupancy?.buildingFullNoRelocation).toBe(true);
      expect(parentTicket.buildingOccupancy?.windowFrom).toBe('2026-11-28');
      expect(parentTicket.urgency.modifiers).toContain('building-full-no-relocation');
      expect(['P0', 'P1']).toContain(parentTicket.urgency.level);

      const ownerSub = parentTicket.subTickets.find((s) => s.team === 'owner-relations');
      const maintSub = parentTicket.subTickets.find((s) => s.team === 'maintenance');
      expect(ownerSub).toBeDefined();
      expect(maintSub).toBeDefined();
      expect(maintSub?.status).toBe('blocked');
      expect(maintSub?.blockedByIds).toContain(ownerSub!.id);

      const informOwnerAction = ownerSub!.proposedActions.find((a) => a.type === 'inform-owner');
      expect(informOwnerAction).toBeDefined();

      // Operator can also inspect the individual ticket
      const singleTicketRes = await api(`/api/tickets/${parentTicket.id}`, { token: operatorToken });
      expect(singleTicketRes.status).toBe(200);

      // 6. Staff calls 1-click approve on owner-relations inform-owner -> unblocks maintenance Baby Ticket!
      //    Server strictly derives audit actor from verified role (ignoring client-supplied actor spoofing).
      const approveRes = await api(
        `/api/tickets/${parentTicket.id}/actions/${informOwnerAction!.id}/approve`,
        {
          method: 'POST',
          token: humanToken,
          headers: { 'content-type': 'application/json', origin: ORIGIN },
          body: JSON.stringify({ actor: 'staff:lena' })
        }
      );
      expect(approveRes.status).toBe(200);
      const approveBody = (await approveRes.json()) as {
        ticket: ParentTicket;
        action: { status: string; approvedBy?: string };
        unblockedSubTicketIds: string[];
      };
      expect(approveBody.action.status).toBe('executed');
      expect(approveBody.action.approvedBy).toBe('staff:human');
      expect(approveBody.unblockedSubTicketIds).toContain(maintSub!.id);
      const updatedMaint = approveBody.ticket.subTickets.find((s) => s.id === maintSub!.id);
      expect(updatedMaint?.status).toBe('open');

      // Staff updates unblocked maintenance Baby Ticket status -> in-progress & checks GET /api/situations
      const subStatusRes = await api(
        `/api/tickets/${parentTicket.id}/subtickets/${maintSub!.id}/status`,
        {
          method: 'POST',
          token: humanToken,
          sessionId,
          headers: { 'content-type': 'application/json', origin: ORIGIN },
          body: JSON.stringify({ status: 'in-progress', note: 'Dispatched local heating technician' })
        }
      );
      expect(subStatusRes.status).toBe(200);
      const subStatusBody = (await subStatusRes.json()) as { subTicket: { status: string } };
      expect(subStatusBody.subTicket.status).toBe('in-progress');

      const sitsRes = await api('/api/situations', { token: humanToken });
      expect(sitsRes.status).toBe(200);
      const sitsBody = (await sitsRes.json()) as {
        situations: Array<{ id: string; whatCanStillHappenCount: number; unitIds: string[] }>;
      };
      expect(sitsBody.situations.length).toBeGreaterThanOrEqual(10);
      expect(sitsBody.situations[0]?.whatCanStillHappenCount).toBeGreaterThan(0);

      // 7. Staff calls POST /api/proactive/scan -> catches S02 (9% lock battery), S04, S05, S08, S10!
      const scanRes = await api('/api/proactive/scan', {
        method: 'POST',
        token: humanToken,
        headers: { origin: ORIGIN }
      });
      expect(scanRes.status).toBe(200);
      const scanBody = (await scanRes.json()) as { signals: ProactiveSignal[] };
      const caughtSituationIds = new Set(
        scanBody.signals.map((s) => s.situationId).filter((id): id is string => Boolean(id))
      );
      for (const expectedSid of ['S02', 'S04', 'S05', 'S08', 'S10']) {
        expect(caughtSituationIds.has(expectedSid), `Expected proactive scan to catch ${expectedSid}`).toBe(true);
      }
      const s02Signal = scanBody.signals.find((s) => s.situationId === 'S02' && s.kind === 'low-battery');
      expect(s02Signal).toBeDefined();
      expect(s02Signal?.summary).toContain('9%');

      // Trigger proactive S02 signal -> creates a real Parent + Baby Ticket
      const triggerRes = await api('/api/proactive/trigger', {
        method: 'POST',
        token: humanToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ signalId: s02Signal!.id })
      });
      expect(triggerRes.status).toBe(201);
      const triggerBody = (await triggerRes.json()) as {
        ticket: ParentTicket;
        created: boolean;
        deduplicated: boolean;
      };
      expect(triggerBody.created).toBe(true);
      expect(triggerBody.ticket.situationId).toBe('S02');

      // 8. Staff calls POST /api/tickets/:id/replay -> replays next situations.json event onto S01 ticket!
      const replayRes = await api(`/api/tickets/${parentTicket.id}/replay`, {
        method: 'POST',
        token: humanToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({})
      });
      expect(replayRes.status).toBe(200);
      const replayBody = (await replayRes.json()) as {
        ticket: ParentTicket;
        replayedEvent: string;
        remainingEvents: number;
      };
      expect(typeof replayBody.replayedEvent).toBe('string');
      expect(replayBody.replayedEvent.length).toBeGreaterThan(0);
      expect(replayBody.ticket.replayedEventCount).toBe(1);
      expect(replayBody.remainingEvents).toBeGreaterThan(0);

      // 9. Staff resolves ticket (autoDraftKb: true); human gets 403 on KB approve; operator gets 200!
      const resolveRes = await api(`/api/tickets/${parentTicket.id}/resolve`, {
        method: 'POST',
        token: humanToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          resolutionSummary: 'Ignition electrode replaced on Vaillant boiler; heating and hot water restored.',
          guestMessage: 'Heating and hot water have been restored. Please let us know if you need anything else.',
          autoDraftKb: true
        })
      });
      expect(resolveRes.status).toBe(200);
      const resolveBody = (await resolveRes.json()) as {
        ticket: ParentTicket;
        kbDraft?: KbUpdateDraft;
      };
      expect(resolveBody.ticket.status).toBe('resolved');
      expect(resolveBody.kbDraft).toBeDefined();
      expect(resolveBody.kbDraft?.status).toBe('pending-approval');

      const draftId = resolveBody.kbDraft!.id;

      // Human trying POST /api/kb-drafts/:id/approve gets 403 forbidden
      const humanApproveKb = await api(`/api/kb-drafts/${draftId}/approve`, {
        method: 'POST',
        token: humanToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({})
      });
      expect(humanApproveKb.status).toBe(403);

      // Operator succeeds (200)
      const operatorApproveKb = await api(`/api/kb-drafts/${draftId}/approve`, {
        method: 'POST',
        token: operatorToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({})
      });
      expect(operatorApproveKb.status).toBe(200);
      const approvedKbBody = (await operatorApproveKb.json()) as { kbDraft: KbUpdateDraft };
      expect(approvedKbBody.kbDraft.status).toBe('approved');
    } finally {
      guestWs.close();
      operatorWs.close();
    }
  });

  it('registers all 5 Gemini Live read-only / draft-only tools and executes them with strict guest-safe filtering and live case_draft WS fan-out', async () => {
    const h = await bootServer({ wireLiveVoice: true });

    const sessionRes = await h.api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        unitId: LINDENHOF_LOFT_31,
        reservationId: ANNA_RESERVATION,
        language: 'en',
        humanLanguage: 'de'
      })
    });
    expect(sessionRes.status).toBe(201);
    const created = (await sessionRes.json()) as SessionCreated;
    const guestWs = new WsClient(h.port, created.session.id);
    await guestWs.auth(created.tokens.guest);

    try {
      await vi.waitFor(() => expect(h.liveConfig()).toBeDefined());
      const declNames = (
        h.liveConfig()?.tools?.flatMap((t) =>
          'functionDeclarations' in t ? t.functionDeclarations ?? [] : []
        ) ?? []
      ).map((d) => d.name);

      expect(declNames).toEqual(
        expect.arrayContaining([
          'get_unit_context',
          'get_stay_status',
          'get_ticket_status',
          'capture_case_update',
          'search_public_web',
          'get_house_context'
        ])
      );

      // Issue 4 tool calls in one batch (within MAX_CALLS_PER_TOOL_MESSAGE = 4)
      h.emitToolCalls([
        { id: 't-unit', name: 'get_unit_context', args: { query: 'wifi heating boiler' } },
        { id: 't-stay', name: 'get_stay_status', args: {} },
        { id: 't-ticket', name: 'get_ticket_status', args: {} },
        {
          id: 't-capture',
          name: 'capture_case_update',
          args: {
            summary: 'Boiler shows F.28 and flat is cold',
            category: 'heating-hot-water',
            facts: [{ key: 'errorCode', value: 'F.28' }],
            readyToSubmit: true
          }
        }
      ]);

      await vi.waitFor(() => expect(h.liveToolResponses.length).toBeGreaterThanOrEqual(4));

      const flatResponses = h.liveToolResponses.flatMap((r) =>
        Array.isArray(r.functionResponses) ? r.functionResponses : [r.functionResponses]
      );
      const byId = (id: string) => flatResponses.find((f) => f?.id === id);

      const unitResp = JSON.stringify(byId('t-unit'));
      expect(unitResp).toContain('"status":"ok"');
      expect(unitResp).not.toMatch(/Frau\s+Wei(?:ß|ss)/i);
      expect(unitResp).not.toMatch(/4[.,]380/);
      expect(unitResp).not.toContain('kontakt@lindenhof-grundbesitz.example');

      const stayResp = JSON.stringify(byId('t-stay'));
      expect(stayResp).toContain('"status":"ok"');
      expect(stayResp).toContain(ANNA_RESERVATION);

      const ticketResp = JSON.stringify(byId('t-ticket'));
      expect(ticketResp).toContain('"status":"not_found"');

      const captureResp = JSON.stringify(byId('t-capture'));
      expect(captureResp).toContain('"status":"ok"');

      // Guest WebSocket received live case_draft triggered by Gemini Live capture_case_update!
      const liveDraft = await guestWs.waitFor(
        'case_draft',
        (e) => e.draft.summary.includes('F.28') && e.draft.status === 'ready-for-review'
      );
      expect(liveDraft.draft.conflictWarnings).toEqual([]);
      expect(liveDraft.draft.buildingOccupancy).toBeUndefined();

      // 5th tool: search_public_web returns honest not_found when Tavily is unconfigured
      h.emitToolCalls([
        { id: 't-web', name: 'search_public_web', args: { query: 'pharmacy Prenzlauer Berg' } }
      ]);
      await vi.waitFor(() => expect(h.liveToolResponses.length).toBeGreaterThanOrEqual(5));
      const webResp = JSON.stringify(
        h.liveToolResponses
          .flatMap((r) => (Array.isArray(r.functionResponses) ? r.functionResponses : [r.functionResponses]))
          .find((f) => f?.id === 't-web')
      );
      expect(webResp).toContain('"status":"not_found"');
    } finally {
      guestWs.close();
    }
  });

  it('validates extended server & System-1 provider configuration honestly and blocks SSRF/credential URLs', () => {
    const cfg = loadServerConfig({
      ARBIO_DATA_DIR: 'fixtures/arbio_data',
      TICKETING_API_URL: 'http://127.0.0.1:4100/',
      TICKETING_API_TOKEN: 'dummy-ticketing-token-0001'
    });
    expect(cfg.arbioDataDir).toMatch(/arbio_data$/);
    expect(cfg.ticketingApiUrl).toBe('http://127.0.0.1:4100');
    expect(cfg.ticketingApiToken).toBe('dummy-ticketing-token-0001');

    expect(() => loadServerConfig({ TICKETING_API_URL: 'ftp://invalid.example' })).toThrow(/http\(s\)/);
    expect(() => loadServerConfig({ TICKETING_API_URL: 'http://user:pass@127.0.0.1:4100' })).toThrow(/credentials/i);
    expect(() => loadServerConfig({ TICKETING_API_URL: 'http://127.0.0.1:4100?token=leak' })).toThrow(/query string/i);
    expect(() => loadServerConfig({ TICKETING_API_URL: 'http://169.254.169.254/latest/meta-data' })).toThrow(/metadata/i);
    expect(() => loadServerConfig({ TICKETING_API_URL: 'http://[fe80::1]:4100' })).toThrow(/metadata/i);
    expect(() => loadServerConfig({ TICKETING_API_URL: 'http://metadata.google.internal' })).toThrow(/metadata/i);

    const prov = providerConfigFrom(
      {
        GEMINI_DECISION_MODEL: 'gemini-3.1-flash-lite',
        SYSTEM_ONE_BACKEND: 'systemone-http',
        SYSTEM_ONE_URL: 'http://127.0.0.1:8091',
        SYSTEM_ONE_MODEL: 'convaiinnovations/laya-multilingual'
      },
      cfg,
      undefined
    );
    expect(prov.decisionModel).toBe('gemini-3.1-flash-lite');
    expect(prov.systemOneBackend).toBe('systemone-http');
    expect(prov.systemOneUrl).toBe('http://127.0.0.1:8091');
    expect(prov.systemOneModel).toBe('convaiinnovations/laya-multilingual');

    expect(() => providerConfigFrom({ SYSTEM_ONE_BACKEND: 'bogus' }, cfg, undefined)).toThrow(
      /SYSTEM_ONE_BACKEND/
    );
  });

  it('never leaks owner thresholds, cost quotes, or building occupancy when a guest submits with an empty summary', async () => {
    const { api } = await bootServer();
    const sessionRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        unitId: LINDENHOF_LOFT_31,
        reservationId: ANNA_RESERVATION,
        language: 'en',
        humanLanguage: 'de'
      })
    });
    expect(sessionRes.status).toBe(201);
    const created = (await sessionRes.json()) as SessionCreated;
    const { id: sessionId } = created.session;
    const { guest: guestToken, human: humanToken } = created.tokens;

    // Submit directly with empty summary and guest facts only (triggers server summary generation)
    const submitRes = await api(`/api/sessions/${sessionId}/case-submit`, {
      method: 'POST',
      token: guestToken,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        facts: [
          { key: 'errorCode', value: 'F.28' },
          { key: 'issue', value: 'Boiler stopped, no heating and no hot water, apartment is 15 degrees' }
        ]
      })
    });
    expect(submitRes.status).toBe(201);
    const submitRaw = await submitRes.text();
    const submitBody = JSON.parse(submitRaw) as {
      draft: CaseDraftSnapshot;
      guestTicket: GuestTicketStatusView;
    };

    expect(submitBody.draft.summary.length).toBeGreaterThan(0);
    expect(submitBody.draft.urgency).toBeUndefined();
    expect(submitBody.draft.buildingOccupancy).toBeUndefined();
    expect(submitBody.draft.conflictWarnings).toEqual([]);
    expect(submitRaw).not.toMatch(/300\s*EUR/i);
    expect(submitRaw).not.toMatch(/4[.,]?380/);
    expect(submitRaw).not.toMatch(/Building occupancy/i);
    expect(submitRaw).not.toMatch(/Staff note/i);
    expect(submitRaw).not.toContain('building-full-no-relocation');
    expect(submitRaw).not.toMatch(/Frau\s+Wei(?:ß|ss)/i);
    expect(submitRaw).not.toContain('kontakt@lindenhof-grundbesitz.example');

    // Staff view retains full internal triage enrichment with clamped occupancy windowFrom
    const staffRes = await api('/api/tickets', { token: humanToken });
    expect(staffRes.status).toBe(200);
    const staffBody = (await staffRes.json()) as { tickets: ParentTicket[] };
    expect(staffBody.tickets[0]?.buildingOccupancy?.buildingFullNoRelocation).toBe(true);
    expect(staffBody.tickets[0]?.buildingOccupancy?.windowFrom).toBe('2026-11-28');
  });

  it('rejects cross-unit reservationId spoofing on session creation while keeping synthetic test IDs working', async () => {
    const { api } = await bootServer();
    const postSession = (body: Record<string, unknown>) =>
      api('/api/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify(body)
      });

    // Anna's Loft 31 reservation MUST NOT attach to Studio 11, a synthetic unit, or an omitted unitId
    const wrongUnit = await postSession({
      unitId: 'unt-04d1cfc2733a',
      reservationId: ANNA_RESERVATION
    });
    expect(wrongUnit.status).toBe(400);
    expect((await wrongUnit.json()) as { error: string }).toEqual({ error: 'invalid_reservation' });

    const nonArbioUnit = await postSession({
      unitId: 'demo-unit-01',
      reservationId: ANNA_RESERVATION
    });
    expect(nonArbioUnit.status).toBe(400);

    const omittedUnit = await postSession({
      reservationId: ANNA_RESERVATION
    });
    expect(omittedUnit.status).toBe(400);

    // Matching alias (kastanienhof-3b -> Loft 31) and synthetic test reservation IDs continue to work
    expect(
      (await postSession({ unitId: 'kastanienhof-3b', reservationId: ANNA_RESERVATION })).status
    ).toBe(201);
    expect(
      (await postSession({ unitId: 'demo-unit-01', reservationId: 'res-synthetic-test-01' })).status
    ).toBe(201);
  });

  it('enforces authorizeStaff hardening: ended sessions return 409, duplicate X-Session-Id returns 400, forceUnblock is operator-only, and /api/cases/ allows 64 KB payloads', async () => {
    const { api, port } = await bootServer();
    const sessionRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        unitId: LINDENHOF_LOFT_31,
        reservationId: ANNA_RESERVATION,
        language: 'en',
        humanLanguage: 'de'
      })
    });
    const created = (await sessionRes.json()) as SessionCreated;
    const { id: sessionId } = created.session;
    const { guest: guestToken, human: humanToken, operator: operatorToken } = created.tokens;

    // Duplicate X-Session-Id headers are rejected with 400
    const dupHeaderStatus = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/api/tickets',
          method: 'GET',
          headers: {
            authorization: `Bearer ${humanToken}`,
            'x-session-id': [sessionId, 'ses_other']
          }
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(dupHeaderStatus).toBe(400);

    // Trailing slash /api/cases/ uses the 64 KB parser (a 20 KB JSON body gets 400 schema error, not 413)
    const oversizedFor16k = JSON.stringify({ pad: 'a'.repeat(20_000) });
    const trailingSlashRes = await api('/api/cases/', {
      method: 'POST',
      token: humanToken,
      sessionId,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: oversizedFor16k
    });
    expect(trailingSlashRes.status).toBe(400);

    // Create a heating ticket with a blocked maintenance sub-ticket
    const submitRes = await api(`/api/sessions/${sessionId}/case-submit`, {
      method: 'POST',
      token: guestToken,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        summary: 'Vaillant boiler F.28 error, no heating and no hot water in 15 C apartment.'
      })
    });
    expect(submitRes.status).toBe(201);

    const ticketsRes = await api('/api/tickets', { token: humanToken, sessionId });
    const ticket = ((await ticketsRes.json()) as { tickets: ParentTicket[] }).tickets[0]!;
    const ownerSub = ticket.subTickets.find((s) => s.team === 'owner-relations')!;
    const maintSub = ticket.subTickets.find((s) => s.team === 'maintenance')!;
    const ownerAction = ownerSub.proposedActions[0]!;
    expect(maintSub.status).toBe('blocked');

    // human role is forbidden from forceUnblock: true (403); operator succeeds (200)
    const humanForce = await api(`/api/tickets/${ticket.id}/subtickets/${maintSub.id}/status`, {
      method: 'POST',
      token: humanToken,
      sessionId,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ status: 'open', forceUnblock: true, actor: 'staff:spoofed' })
    });
    expect(humanForce.status).toBe(403);

    const operatorForce = await api(`/api/tickets/${ticket.id}/subtickets/${maintSub.id}/status`, {
      method: 'POST',
      token: operatorToken,
      sessionId,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ status: 'open', forceUnblock: true, actor: 'staff:spoofed' })
    });
    expect(operatorForce.status).toBe(200);
    const forceBody = (await operatorForce.json()) as { ticket: ParentTicket };
    expect(forceBody.ticket.timeline.some((e) => e.actor === 'staff:operator')).toBe(true);
    expect(forceBody.ticket.timeline.some((e) => e.actor === 'staff:spoofed')).toBe(false);

    // Resolve with autoDraftKb so we also have a real KB draft ID before ending the session
    const resolveForKb = await api(`/api/tickets/${ticket.id}/resolve`, {
      method: 'POST',
      token: humanToken,
      sessionId,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        resolutionSummary: 'Replaced ignition electrode on Vaillant boiler.',
        autoDraftKb: true,
        actor: 'staff:spoofed'
      })
    });
    expect(resolveForKb.status).toBe(200);
    const kbDraftId = ((await resolveForKb.json()) as { kbDraft?: KbUpdateDraft }).kbDraft!.id;

    // End the session, then confirm EVERY staff/operator mutation route returns 409 session_ended
    const endRes = await api(`/api/sessions/${sessionId}/end`, {
      method: 'POST',
      token: operatorToken,
      headers: { origin: ORIGIN }
    });
    expect(endRes.status).toBe(200);

    const endedMutations: Array<{ path: string; token: string; body: Record<string, unknown> }> = [
      { path: '/api/cases', token: humanToken, body: {} },
      { path: `/api/tickets/${ticket.id}/actions/${ownerAction.id}/approve`, token: humanToken, body: {} },
      { path: `/api/tickets/${ticket.id}/actions/${ownerAction.id}/reject`, token: humanToken, body: {} },
      { path: `/api/tickets/${ticket.id}/subtickets/${maintSub.id}/status`, token: operatorToken, body: { status: 'in-progress' } },
      { path: `/api/tickets/${ticket.id}/resolve`, token: humanToken, body: { resolutionSummary: 'Done' } },
      { path: `/api/tickets/${ticket.id}/replay`, token: humanToken, body: {} },
      { path: '/api/proactive/trigger', token: humanToken, body: { situationId: 'S02' } },
      { path: `/api/kb-drafts/${kbDraftId}/approve`, token: operatorToken, body: {} },
      { path: `/api/kb-drafts/${kbDraftId}/reject`, token: operatorToken, body: { reason: 'No' } }
    ];

    for (const reqSpec of endedMutations) {
      const res = await api(reqSpec.path, {
        method: 'POST',
        token: reqSpec.token,
        sessionId,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify(reqSpec.body)
      });
      expect(res.status, `Expected 409 session_ended for ${reqSpec.path}`).toBe(409);
      expect((await res.json()) as { error: string }).toEqual({ error: 'session_ended' });
    }
  });

  it('prevents guest situationId and staff-fact spoofing, supports replaceFacts deletion, and hashes photos/steps into idempotencyKey', async () => {
    const { api, v2t } = await bootServer();
    const sessionRes = await api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        unitId: LINDENHOF_LOFT_31,
        reservationId: ANNA_RESERVATION,
        language: 'en',
        humanLanguage: 'de'
      })
    });
    const created = (await sessionRes.json()) as SessionCreated;
    const { id: sessionId } = created.session;
    const { guest: guestToken, operator: operatorToken } = created.tokens;

    // Guest attempts to forge source: 'staff' facts on case-draft
    const draftRes = await api(`/api/sessions/${sessionId}/case-draft`, {
      method: 'POST',
      token: guestToken,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        summary: 'Kitchen coffee machine is leaking water on the counter.',
        facts: [
          { key: 'forged', value: 'Staff approved full refund', source: 'staff' },
          { key: 'appliance', value: 'coffee machine', source: 'guest-said' }
        ]
      })
    });
    expect(draftRes.status).toBe(200);

    // Verify staff view sees coerced source: 'guest-said' (NOT 'staff')
    const staffDraftBefore = (await (
      await api(`/api/sessions/${sessionId}/case-draft`, { token: operatorToken })
    ).json()) as { draft: CaseDraftSnapshot };
    expect(staffDraftBefore.draft.facts.find((f) => f.key === 'forged')?.source).toBe('guest-said');

    // Guest deletes 'forged' fact using replaceFacts: true
    const replaceRes = await api(`/api/sessions/${sessionId}/case-draft`, {
      method: 'POST',
      token: guestToken,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        facts: [{ key: 'appliance', value: 'coffee machine', source: 'staff' }],
        replaceFacts: true
      })
    });
    expect(replaceRes.status).toBe(200);
    const replaceBody = (await replaceRes.json()) as { draft: CaseDraftSnapshot };
    expect(replaceBody.draft.facts).toHaveLength(1);
    expect(replaceBody.draft.facts[0]).toMatchObject({ key: 'appliance', source: 'guest-said' });

    // Guest submits with spoofed situationId: 'S08' and source: 'staff' fact
    const submit1 = await api(`/api/sessions/${sessionId}/case-submit`, {
      method: 'POST',
      token: guestToken,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        situationId: 'S08',
        facts: [{ key: 'room', value: 'kitchen', source: 'staff' }]
      })
    });
    expect(submit1.status).toBe(201);
    const submit1Body = (await submit1.json()) as { guestTicket: GuestTicketStatusView };
    const storedTicket1 = v2t.tickets.getTicket(submit1Body.guestTicket.ticketId)!;
    expect(storedTicket1.situationId).not.toBe('S08');
    const storedCase1 = v2t.tickets.getCase(storedTicket1.caseIds[0]!)!;
    expect(storedCase1.facts.find((f) => f.key === 'room')?.source).toBe('guest-said');

    // Adding a photo + attempted step produces a distinct idempotencyKey (not deduplicated)
    const beforeTimelineLen = storedTicket1.timeline.length;
    const photoForm = new FormData();
    photoForm.set('caption', 'Leaking coffee machine');
    photoForm.set('file', new Blob([VALID_PNG_BYTES], { type: 'image/png' }), 'coffee.png');
    expect(
      (
        await api(`/api/sessions/${sessionId}/case-photo`, {
          method: 'POST',
          token: guestToken,
          headers: { origin: ORIGIN },
          body: photoForm
        })
      ).status
    ).toBe(201);

    const submit2 = await api(`/api/sessions/${sessionId}/case-submit`, {
      method: 'POST',
      token: guestToken,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        attemptedSteps: ['Unplugged coffee machine and wiped counter']
      })
    });
    expect(submit2.status).toBe(201);
    const storedTicket2 = v2t.tickets.getTicket(submit1Body.guestTicket.ticketId)!;
    expect(storedTicket2.timeline.length).toBeGreaterThan(beforeTimelineLen);
    expect(storedTicket2.timeline.some((e) => e.kind === 'case-updated')).toBe(true);
    const storedCase2 = v2t.tickets.getCase(storedTicket2.caseIds[0]!)!;
    expect(storedCase2.photos).toHaveLength(1);
    expect(storedCase2.photos[0]?.caption).toBe('Leaking coffee machine');
    expect(storedCase2.attemptedSteps).toContain('Unplugged coffee machine and wiped counter');

    // Re-submitting identical state is deduplicated (timeline does not grow)
    const afterUpdateTimelineLen = storedTicket2.timeline.length;
    const submit3 = await api(`/api/sessions/${sessionId}/case-submit`, {
      method: 'POST',
      token: guestToken,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({})
    });
    expect(submit3.status).toBe(201);
    expect(v2t.tickets.getTicket(submit1Body.guestTicket.ticketId)!.timeline.length).toBe(
      afterUpdateTimelineLen
    );
  });

  it('hardens outbound TICKETING_API_URL fetch options/size limit and forwards provideToolResult when RECORD_SESSIONS=true', async () => {
    // 1. Outbound ticketing API fetch sends redirect: 'error', credentials: 'omit', bearer token,
    //    and rejects oversized (> 256 KB) responses cleanly with local TicketService fallback.
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const oversizedBody = JSON.stringify({ pad: 'x'.repeat(270 * 1024) });
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(oversizedBody, {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    };
    const warnings: string[] = [];
    const orchestrator = createV2TOrchestrator({
      allowLiveTriage: false,
      ticketingApiUrl: 'http://127.0.0.1:4100',
      ticketingApiToken: 'dummy-outbound-token-9999',
      fetchImpl: fakeFetch,
      warn: (msg) => warnings.push(msg)
    });

    const submitted = await orchestrator.submitDraft({
      sessionId: 'ses_outbound_1',
      unitId: LINDENHOF_LOFT_31,
      reservationId: ANNA_RESERVATION,
      language: 'en',
      summary: 'Radiator valve is stuck in bedroom.'
    });
    expect(submitted.ticket.id).toMatch(/^tkt_/);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:4100/api/cases');
    expect(calls[0]?.init?.redirect).toBe('error');
    expect(calls[0]?.init?.credentials).toBe('omit');
    expect((calls[0]?.init?.headers as Record<string, string>)['authorization']).toBe(
      'Bearer dummy-outbound-token-9999'
    );
    expect(warnings.some((w) => /256 KB/i.test(w))).toBe(true);
    expect(warnings.join('\n')).not.toContain('dummy-outbound-token-9999');

    // 2. SessionRecorder forwards provideToolResult when defined on VoiceConnection
    const tempDir = await mkdtemp(join(tmpdir(), 'arbio-v2t-recorder-'));
    try {
      const recorder = new SessionRecorder({ dataDir: tempDir });
      const toolResults: Array<{ id: string; result: VoiceToolResult }> = [];
      const baseProviders = createFakeProviders();
      const baseConnectVoice = baseProviders.connectVoice.bind(baseProviders);
      baseProviders.connectVoice = async (language, modeEpoch, callbacks) => {
        const conn = await baseConnectVoice(language, modeEpoch, callbacks);
        const withToolResult: VoiceConnection = {
          ...conn,
          provideToolResult: (id, result) => {
            toolResults.push({ id, result });
          }
        };
        return withToolResult;
      };

      const tappedPort = recorder.providersFor('ses_rec_tools', baseProviders);
      const tappedConn = await tappedPort.connectVoice('en', 1, {
        onTranscript: () => undefined,
        onAudio: () => undefined,
        onHealth: () => undefined,
        onError: () => undefined
      });
      expect(typeof tappedConn.provideToolResult).toBe('function');
      tappedConn.provideToolResult?.('call-1', {
        status: 'ok',
        retryable: false,
        message: 'Done'
      });
      expect(toolResults).toEqual([
        { id: 'call-1', result: { status: 'ok', retryable: false, message: 'Done' } }
      ]);
      await recorder.close();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('streams real-time execution trace steps to operator & human ONLY (403 & zero WS trace events for guest) across every pipeline stage', async () => {
    const h = await bootServer({ wireLiveVoice: true });

    const sessionRes = await h.api('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        unitId: LINDENHOF_LOFT_31,
        reservationId: ANNA_RESERVATION,
        language: 'en',
        humanLanguage: 'de'
      })
    });
    expect(sessionRes.status).toBe(201);
    const created = (await sessionRes.json()) as SessionCreated;
    const { id: sessionId } = created.session;
    const { guest: guestToken, human: humanToken, operator: operatorToken } = created.tokens;

    // 1. Auth boundary on GET /api/sessions/:id/trace
    expect((await h.api(`/api/sessions/${sessionId}/trace`)).status).toBe(401);
    const guestTraceRes = await h.api(`/api/sessions/${sessionId}/trace`, { token: guestToken });
    expect(guestTraceRes.status).toBe(403);
    expect((await guestTraceRes.json()) as { error: string }).toEqual({ error: 'forbidden' });

    // Connect guest, human, and operator WebSockets
    const guestWs = new WsClient(h.port, sessionId);
    const humanWs = new WsClient(h.port, sessionId);
    const operatorWs = new WsClient(h.port, sessionId);
    await guestWs.auth(guestToken);
    await humanWs.auth(humanToken);
    await operatorWs.auth(operatorToken);

    try {
      await vi.waitFor(() => expect(h.liveConfig()).toBeDefined());

      // 2. Guest sends typed speech -> triggers `speech` + `supervisor` trace steps
      guestWs.ws.send(
        JSON.stringify({
          type: 'text',
          text: 'The Vaillant boiler shows F.28 and there is no heating or hot water with our toddler.',
          language: 'en'
        })
      );

      await operatorWs.waitFor('trace', (e) => e.step.stage === 'speech' && e.step.status === 'ok');
      await operatorWs.waitFor(
        'trace',
        (e) => e.step.stage === 'supervisor' && (e.step.status === 'ok' || e.step.status === 'warning')
      );

      // 3. Emit voice tool calls (both extended tool & legacy get_house_context) -> running -> ok in place!
      h.emitToolCalls([
        { id: 'trc-unit-1', name: 'get_unit_context', args: { query: 'boiler heating' } },
        {
          id: 'trc-cap-1',
          name: 'capture_case_update',
          args: {
            summary: 'No heating or hot water; Vaillant boiler displays error F.28; apartment is 15 C with toddler.',
            category: 'heating-hot-water',
            facts: [
              { key: 'errorCode', value: 'F.28' },
              { key: 'vulnerableGuest', value: 'two year old toddler' }
            ],
            readyToSubmit: true
          }
        },
        { id: 'trc-house-1', name: 'get_house_context', args: { query: 'wifi' } }
      ]);

      await operatorWs.waitFor(
        'trace',
        (e) => e.step.id === 'trc_tool_trc-unit-1' && e.step.status === 'ok'
      );
      await operatorWs.waitFor(
        'trace',
        (e) => e.step.id === 'trc_tool_trc-cap-1' && e.step.status === 'ok'
      );
      await operatorWs.waitFor(
        'trace',
        (e) => e.step.id === 'trc_tool_trc-house-1' && e.step.status !== 'running'
      );

      // Verify in-place running -> ok transition happened on the operator WebSocket stream
      const unitToolEvents = operatorWs.events.filter(
        (e): e is Extract<ServerEvent, { type: 'trace' }> =>
          e.type === 'trace' && e.step.id === 'trc_tool_trc-unit-1'
      );
      expect(unitToolEvents.some((e) => e.step.status === 'running')).toBe(true);
      expect(unitToolEvents.some((e) => e.step.status === 'ok')).toBe(true);

      // 4. Guest submits case -> streams context-enrich, system-one, policy-firewall, ticket-intake!
      const submitRes = await h.api(`/api/sessions/${sessionId}/case-submit`, {
        method: 'POST',
        token: guestToken,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({})
      });
      expect(submitRes.status).toBe(201);

      const policyEvent = await operatorWs.waitFor(
        'trace',
        (e) => e.step.stage === 'policy-firewall' && e.step.status === 'blocked'
      );
      expect(policyEvent.step.live).toBe(false);
      await operatorWs.waitFor(
        'trace',
        (e) => e.step.stage === 'ticket-intake' && e.step.status === 'ok'
      );

      // 5. Staff approves owner-relations action, triggers scenario S02, resolves & approves KB -> human-action steps!
      const ticketsRes = await h.api('/api/tickets', { token: humanToken, sessionId });
      const ticket = ((await ticketsRes.json()) as { tickets: ParentTicket[] }).tickets[0]!;
      const ownerSub = ticket.subTickets.find((s) => s.team === 'owner-relations')!;
      const ownerAction = ownerSub.proposedActions.find((a) => a.type === 'inform-owner')!;

      const approveRes = await h.api(
        `/api/tickets/${ticket.id}/actions/${ownerAction.id}/approve`,
        {
          method: 'POST',
          token: humanToken,
          sessionId,
          headers: { 'content-type': 'application/json', origin: ORIGIN },
          body: JSON.stringify({})
        }
      );
      expect(approveRes.status).toBe(200);

      const triggerRes = await h.api('/api/proactive/trigger', {
        method: 'POST',
        token: humanToken,
        sessionId,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ situationId: 'S02' })
      });
      expect(triggerRes.status).toBe(201);

      const resolveRes = await h.api(`/api/tickets/${ticket.id}/resolve`, {
        method: 'POST',
        token: humanToken,
        sessionId,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          resolutionSummary: 'Replaced ignition electrode on Vaillant boiler.',
          autoDraftKb: true
        })
      });
      expect(resolveRes.status).toBe(200);
      const kbDraftId = ((await resolveRes.json()) as { kbDraft?: KbUpdateDraft }).kbDraft!.id;

      const kbApproveRes = await h.api(`/api/kb-drafts/${kbDraftId}/approve`, {
        method: 'POST',
        token: operatorToken,
        sessionId,
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({})
      });
      expect(kbApproveRes.status).toBe(200);

      await operatorWs.waitFor(
        'trace',
        (e) => e.step.stage === 'human-action' && e.step.nodeName === 'Operator KB Draft Approval'
      );
      await humanWs.waitFor(
        'trace',
        (e) => e.step.stage === 'human-action' && e.step.nodeName === 'Approve Action'
      );

      // 6. Verify REST GET /api/sessions/:id/trace for both operator & human
      const opTraceRes = await h.api(`/api/sessions/${sessionId}/trace`, { token: operatorToken });
      expect(opTraceRes.status).toBe(200);
      const opTraceBody = (await opTraceRes.json()) as { steps: ExecutionTraceStep[] };

      const humanTraceRes = await h.api(`/api/sessions/${sessionId}/trace`, { token: humanToken });
      expect(humanTraceRes.status).toBe(200);
      const humanTraceBody = (await humanTraceRes.json()) as { steps: ExecutionTraceStep[] };
      expect(humanTraceBody.steps.length).toBe(opTraceBody.steps.length);

      // Every single step matches the locked contract schema and has unique upserted IDs
      const ids = new Set<string>();
      for (const step of opTraceBody.steps) {
        expect(() => executionTraceStepSchema.parse(step)).not.toThrow();
        expect(ids.has(step.id)).toBe(false);
        ids.add(step.id);
      }

      const stages = new Set(opTraceBody.steps.map((s) => s.stage));
      for (const requiredStage of [
        'speech',
        'voice-tool',
        'supervisor',
        'context-enrich',
        'system-one',
        'policy-firewall',
        'ticket-intake',
        'human-action'
      ] as const) {
        expect(stages.has(requiredStage), `Expected trace stage "${requiredStage}"`).toBe(true);
      }

      // Proactive/situation trigger also streamed its own 4-stage pipeline onto this active session
      expect(opTraceBody.steps.filter((s) => s.stage === 'ticket-intake').length).toBeGreaterThanOrEqual(2);

      // Approve Action trace highlights unblockedSubTicketIds
      const approveTrace = opTraceBody.steps.find(
        (s) => s.stage === 'human-action' && s.nodeName === 'Approve Action'
      );
      expect(approveTrace).toBeDefined();
      expect(
        (approveTrace?.output as { unblockedSubTicketIds?: string[] })?.unblockedSubTicketIds?.length
      ).toBeGreaterThan(0);

      // Resolve trace highlights KB Quality Gate piiClean & passed
      const resolveTrace = opTraceBody.steps.find(
        (s) => s.stage === 'human-action' && s.nodeName === 'Resolve Ticket & KB Quality Gate'
      );
      expect(resolveTrace).toBeDefined();
      expect((resolveTrace?.output as { piiClean?: boolean; passed?: boolean })?.piiClean).toBe(true);
      expect((resolveTrace?.output as { piiClean?: boolean; passed?: boolean })?.passed).toBe(true);

      // 7. CRITICAL SECURITY INVARIANT: Guest WebSocket received ZERO trace events!
      const guestTraceEvents = guestWs.events.filter((e) => e.type === 'trace');
      expect(guestTraceEvents).toHaveLength(0);
    } finally {
      guestWs.close();
      humanWs.close();
      operatorWs.close();
    }
  });
});
