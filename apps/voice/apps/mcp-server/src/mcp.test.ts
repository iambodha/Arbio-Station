import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type {
  BuildingOccupancy,
  CaseIntakePayload,
  GuestTicketStatusView,
  KbUpdateDraft,
  ParentTicket,
  ProactiveSignal
} from '@arbio-station/voice-contracts';
import {
  ARBIO_MCP_TOOL_NAMES,
  ArbioMcpError,
  UNIT_CONTEXT_RESOURCE_TEMPLATE,
  createArbioMcpServer,
  parseMcpRoleFromEnv,
  sanitizeGuestContext,
  startStdioMcpServer,
  type ArbioMcpHandlers,
  type McpRole,
  type OncallRosterResult,
  type ResolvedUnitContext,
  type SubmitCaseResult
} from './index.js';

const NOW_ISO = '2026-11-28T15:00:00Z';
const TEST_UNIT_ID = 'unt-a80ad179fd0b';
const TEST_RESERVATION_ID = 'res-2026-0042';

function makeBuildingOccupancy(): BuildingOccupancy {
  return {
    buildingId: 'bld-berlin-mitte-01',
    propertyId: 'prop-berlin-01',
    buildingName: 'Torstrasse 42',
    city: 'Berlin',
    totalUnits: 6,
    occupiedUnits: 6,
    freeSameBuildingUnits: [],
    freeSameCityUnits: ['unt-berlin-spare-09'],
    occupancyRate: 1,
    buildingFullNoRelocation: true,
    evaluatedAt: NOW_ISO,
    windowFrom: '2026-11-28',
    windowTo: '2026-11-30',
    reason: 'All 6 Arbio units in Torstrasse 42 are occupied through 2026-11-30.'
  };
}

function makeProactiveSignals(): ProactiveSignal[] {
  return [
    {
      id: 'sig-lock-001',
      kind: 'low-battery',
      severity: 'P1',
      unitId: TEST_UNIT_ID,
      buildingId: 'bld-berlin-mitte-01',
      reservationId: TEST_RESERVATION_ID,
      title: 'Smart lock battery critically low (8%)',
      summary: 'Nuki smart lock reported 8% battery ahead of evening arrival.',
      evidenceIds: ['iot-nuki-8841'],
      suggestedTeam: 'local-ops',
      situationId: 'sit-01',
      detectedAt: NOW_ISO
    }
  ];
}

function makeOncallRoster(): OncallRosterResult {
  return {
    evaluatedAt: NOW_ISO,
    team: 'maintenance',
    city: 'Berlin',
    members: [
      {
        id: 'staff-m-01',
        name: 'Lukas Weber',
        team: 'maintenance',
        role: 'Field Technician',
        city: 'Berlin',
        shiftStatus: 'on-duty',
        shiftWindow: '08:00-20:00 CET'
      }
    ]
  };
}

function makeValidCaseIntakePayload(): CaseIntakePayload {
  return {
    idempotencyKey: 'idem-case-2026-001',
    case: {
      id: 'case-2026-001',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      channel: 'voice',
      reporter: 'guest',
      language: 'en',
      unitId: TEST_UNIT_ID,
      reservationId: TEST_RESERVATION_ID,
      city: 'Berlin',
      summary: 'Guest reports no hot water and radiators remain cold after thermostat check.',
      category: 'heating-hot-water',
      scope: 'unit',
      urgency: {
        level: 'P1',
        baseLevel: 'P2',
        modifiers: ['cold-season', 'building-full-no-relocation'],
        reason: 'Cold weather and building at 100% occupancy prevent in-building relocation.'
      },
      guestImpact: 'cannot-use',
      sentiment: 'frustrated',
      resolvability: 'on-site',
      facts: [
        {
          key: 'symptom',
          value: 'No hot water in bathroom or kitchen',
          source: 'guest-said'
        }
      ],
      attemptedSteps: ['Checked radiator valve at setting 5'],
      photos: [],
      openQuestions: [],
      proposedActions: [
        {
          id: 'act-001',
          type: 'dispatch-maintenance',
          team: 'maintenance',
          risk: 'needs-approval',
          status: 'proposed',
          label: 'Dispatch Berlin maintenance tech today 16:00-18:00'
        }
      ],
      status: 'escalated',
      ticketIds: []
    },
    subTicketDrafts: [
      {
        key: 'maint-boiler',
        team: 'maintenance',
        title: 'Inspect apartment heating and hot water boiler',
        summary: 'Boiler pressure or circuit breaker needs on-site inspection.',
        suggestedOwner: 'Lukas Weber',
        ownerShiftStatus: 'on-duty',
        urgency: 'P1',
        blockedByKeys: [],
        requiredBeforeExecution: false,
        proposedActions: [],
        evidenceRefs: ['transcript:turn-1']
      }
    ],
    buildingOccupancy: makeBuildingOccupancy(),
    conflictWarnings: [],
    needsHumanTriage: false,
    triageProvenance: {
      engine: 'deterministic-rules',
      live: false
    }
  };
}

function makeParentTicket(): ParentTicket {
  return {
    id: 'tkt-2026-001',
    title: 'No hot water in unit unt-a80ad179fd0b',
    caseIds: ['case-2026-001'],
    unitId: TEST_UNIT_ID,
    reservationId: TEST_RESERVATION_ID,
    city: 'Berlin',
    scope: 'unit',
    team: 'guest-support',
    owner: 'staff-gs-01',
    status: 'triaged',
    urgency: {
      level: 'P1',
      baseLevel: 'P2',
      modifiers: ['cold-season', 'building-full-no-relocation'],
      reason: 'Cold season with no relocation units available in building.'
    },
    guestStatus: 'Our local technician has been notified and will confirm an arrival window shortly.',
    proposedActions: [],
    linkedTicketIds: [],
    timeline: [
      {
        at: NOW_ISO,
        actor: 'arbio-station',
        kind: 'created',
        text: 'Ticket created from guest voice session.',
        guestVisible: true
      },
      {
        at: NOW_ISO,
        actor: 'system',
        kind: 'note',
        text: 'INTERNAL: Owner approval threshold EUR 300; smart lock battery 8%.',
        guestVisible: false
      }
    ],
    subTickets: [
      {
        id: 'sub-2026-001',
        parentTicketId: 'tkt-2026-001',
        key: 'maint-boiler',
        team: 'maintenance',
        title: 'Inspect apartment heating and hot water boiler',
        summary: 'Check boiler pressure and reset fuse.',
        owner: 'Lukas Weber',
        ownerShiftStatus: 'on-duty',
        status: 'assigned',
        urgency: 'P1',
        blockedByIds: [],
        proposedActions: [],
        evidenceRefs: ['transcript:turn-1'],
        notes: ['Internal cost quote estimate EUR 180'],
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO
      }
    ],
    buildingOccupancy: makeBuildingOccupancy(),
    conflictWarnings: [],
    needsHumanTriage: false,
    triageProvenance: {
      engine: 'deterministic-rules',
      live: false
    },
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO
  };
}

function makeGuestTicketViews(): GuestTicketStatusView[] {
  return [
    {
      ticketId: 'tkt-2026-001',
      title: 'Heating and hot water support',
      status: 'in-progress',
      urgencyLevel: 'P1',
      guestStatus: 'A technician is scheduled for today between 16:00 and 18:00.',
      updatedAt: NOW_ISO,
      visibleEvents: [
        {
          at: NOW_ISO,
          actor: 'arbio-station',
          kind: 'guest-update',
          text: 'We have logged your heating issue and alerted our local team.',
          guestVisible: true
        },
        // Intentionally injected hidden event to verify defense-in-depth stripping!
        {
          at: NOW_ISO,
          actor: 'staff:ops',
          kind: 'note',
          text: 'PRIVATE: owner phone +49-30-555-0199, vendor quote EUR 240.',
          guestVisible: false
        }
      ]
    }
  ];
}

function makeKbUpdateDraft(): KbUpdateDraft {
  return {
    id: 'kb-draft-001',
    ticketId: 'tkt-2026-001',
    unitId: TEST_UNIT_ID,
    scope: 'unit',
    title: 'Boiler reset procedure for Torstrasse 42 units',
    proposedContent: 'Check hallway fuse switch #3 before dispatching HVAC vendor.',
    targetLayer: 'unit',
    rationale: 'Resolved 3 heating incidents without external plumber dispatch.',
    qualityGate: {
      passed: true,
      piiClean: true,
      contradictionFree: true,
      confidence: 0.92,
      engine: 'deterministic-kb-gate',
      notes: ['No guest or owner PII detected.']
    },
    status: 'pending-approval',
    createdAt: NOW_ISO
  };
}

function createMockHandlers() {
  const resolveContext = vi.fn<ArbioMcpHandlers['resolveContext']>(async (input): Promise<ResolvedUnitContext> => ({
    unitId: input.unitId,
    audience: input.audience,
    city: 'Berlin',
    buildingId: 'bld-berlin-mitte-01',
    summary: input.audience === 'guest' ? 'Guest house guide summary' : 'Full staff operational dossier',
    sources: [
      {
        id: 'src-guest-1',
        title: 'Apartment House Guide',
        unitId: input.unitId,
        version: 'v1',
        excerpt: 'Wi-Fi password is posted inside the hallway cabinet.',
        kind: 'house',
        maySpeak: true,
        mayDisplay: true
      },
      {
        id: 'src-private-1',
        title: 'Owner Contract & Escalation Thresholds',
        unitId: input.unitId,
        version: 'v1',
        excerpt: 'Owner email owner@example.internal, max pre-approved spend EUR 250.',
        kind: 'history',
        maySpeak: false,
        mayDisplay: false
      }
    ],
    // Included intentionally so tests verify staff sees them while guest projection strips them!
    conflictWarnings: [
      {
        id: 'conf-1',
        topic: 'checkout-time',
        field: 'checkoutTime',
        winnerSource: 'reservation',
        winnerValue: '11:00',
        supersededSource: 'house-manual',
        supersededValue: '10:00',
        severity: 'warning',
        summary: 'House manual says 10:00, reservation confirms 11:00.'
      }
    ],
    ownerEmail: 'owner@example.internal',
    ownerPhone: '+49-30-555-0199',
    costQuotes: [{ vendor: 'Berlin HVAC', eur: 240 }],
    smartLockInternals: { batteryPct: 8, serial: 'NK-991' },
    precedentNotes: ['Prior guest had thermostat shutoff in Nov 2025.'],
    facts: {
      wifiName: 'Arbio-Mitte-3B',
      ownerThreshold: 300,
      lockBattery: 8
    }
  }));

  const checkBuildingOccupancy = vi.fn<ArbioMcpHandlers['checkBuildingOccupancy']>(async () => makeBuildingOccupancy());
  const scanProactiveSignals = vi.fn<ArbioMcpHandlers['scanProactiveSignals']>(async () => makeProactiveSignals());
  const getOncallRoster = vi.fn<ArbioMcpHandlers['getOncallRoster']>(async () => makeOncallRoster());
  const triageAndBuildCase = vi.fn<ArbioMcpHandlers['triageAndBuildCase']>(async () => makeValidCaseIntakePayload());
  const submitCase = vi.fn<ArbioMcpHandlers['submitCase']>(async (): Promise<SubmitCaseResult> => ({
    ticket: makeParentTicket(),
    created: true,
    deduplicated: false
  }));
  const listGuestTicketViews = vi.fn<ArbioMcpHandlers['listGuestTicketViews']>(async () => makeGuestTicketViews());
  const listStaffTickets = vi.fn<ArbioMcpHandlers['listStaffTickets']>(async () => [makeParentTicket()]);
  const proposeKbUpdate = vi.fn<ArbioMcpHandlers['proposeKbUpdate']>(async () => makeKbUpdateDraft());
  const listUnits = vi.fn<NonNullable<ArbioMcpHandlers['listUnits']>>(async () => [
    { unitId: TEST_UNIT_ID, name: 'Torstrasse 42 Apt 3B', description: 'Berlin Mitte 2BR' }
  ]);

  const handlers: ArbioMcpHandlers = {
    resolveContext,
    checkBuildingOccupancy,
    scanProactiveSignals,
    getOncallRoster,
    triageAndBuildCase,
    submitCase,
    listGuestTicketViews,
    listStaffTickets,
    proposeKbUpdate,
    listUnits
  };

  return {
    handlers,
    spies: {
      resolveContext,
      checkBuildingOccupancy,
      scanProactiveSignals,
      getOncallRoster,
      triageAndBuildCase,
      submitCase,
      listGuestTicketViews,
      listStaffTickets,
      proposeKbUpdate,
      listUnits
    }
  };
}

function getFirstTextContent(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content;
  const first = content?.[0];
  if (!first || first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error(`Expected text content in MCP tool result, got: ${JSON.stringify(result)}`);
  }
  return first.text;
}

const activeClosers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (activeClosers.length > 0) {
    const close = activeClosers.pop();
    if (close) {
      await close();
    }
  }
});

async function connectTestPair(
  role: McpRole,
  options?: { onError?: (ctx: { toolName?: string; resourceUri?: string; error: unknown }) => void }
) {
  const { handlers, spies } = createMockHandlers();
  const server = createArbioMcpServer({
    role,
    handlers,
    ...(options?.onError ? { onError: options.onError } : {})
  });
  const client = new Client({ name: `test-client-${role}`, version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  activeClosers.push(async () => {
    await client.close();
    await server.close();
  });

  return { client, server, handlers, spies };
}

describe('Arbio Hybrid Role-Scoped MCP Server', () => {
  it('1. lists all 8 Arbio tools cleanly via client.listTools()', async () => {
    const { client } = await connectTestPair('staff-agent');

    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);

    expect(names).toHaveLength(8);
    expect(names).toEqual([...ARBIO_MCP_TOOL_NAMES]);
    for (const tool of listed.tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.description).toBeTruthy();
    }
  });

  it('2. coerces guest-readonly arbio_resolve_context audience to "guest" and strips staff-private fields', async () => {
    const { client, spies } = await connectTestPair('guest-readonly');

    const result = await client.callTool({
      name: 'arbio_resolve_context',
      arguments: {
        unitId: TEST_UNIT_ID,
        audience: 'staff',
        query: 'wifi and checkout'
      }
    });

    expect(result.isError).not.toBe(true);
    expect(spies.resolveContext).toHaveBeenCalledTimes(1);
    expect(spies.resolveContext).toHaveBeenCalledWith({
      unitId: TEST_UNIT_ID,
      audience: 'guest',
      query: 'wifi and checkout'
    });

    const parsed = JSON.parse(getFirstTextContent(result)) as Record<string, unknown>;
    expect(parsed['audience']).toBe('guest');
    expect(parsed['unitId']).toBe(TEST_UNIT_ID);
    expect(parsed['conflictWarnings']).toBeUndefined();
    expect(parsed['ownerEmail']).toBeUndefined();
    expect(parsed['ownerPhone']).toBeUndefined();
    expect(parsed['costQuotes']).toBeUndefined();
    expect(parsed['smartLockInternals']).toBeUndefined();
    expect(parsed['precedentNotes']).toBeUndefined();
    expect(parsed['facts']).toEqual({ wifiName: 'Arbio-Mitte-3B' });

    const sources = parsed['sources'] as Array<{ id: string; mayDisplay: boolean }>;
    expect(sources).toHaveLength(1);
    expect(sources[0]?.id).toBe('src-guest-1');
  });

  it('3. denies guest-readonly access to staff and operator-admin tools without calling underlying handlers', async () => {
    const { client, spies } = await connectTestPair('guest-readonly');

    const deniedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      {
        name: 'arbio_check_building_occupancy',
        arguments: { unitId: TEST_UNIT_ID }
      },
      {
        name: 'arbio_scan_proactive_signals',
        arguments: { unitId: TEST_UNIT_ID }
      },
      {
        name: 'arbio_get_oncall_roster',
        arguments: { team: 'maintenance', city: 'Berlin' }
      },
      {
        name: 'arbio_triage_and_build_case',
        arguments: {
          unitId: TEST_UNIT_ID,
          summary: 'No hot water in apartment'
        }
      },
      {
        name: 'arbio_submit_case',
        arguments: makeValidCaseIntakePayload() as unknown as Record<string, unknown>
      },
      {
        name: 'arbio_propose_kb_update',
        arguments: {
          ticketId: 'tkt-2026-001',
          unitId: TEST_UNIT_ID,
          title: 'Boiler reset instructions',
          proposedContent: 'Reset hallway switch #3.',
          rationale: 'Recurring cold-water ticket fix.'
        }
      }
    ];

    for (const call of deniedCalls) {
      const result = await client.callTool(call);
      expect(result.isError).toBe(true);
      const text = getFirstTextContent(result);
      expect(text).toContain('FORBIDDEN:');
      expect(text).toContain(call.name);
      expect(text).toContain('requires role');
    }

    expect(spies.checkBuildingOccupancy).not.toHaveBeenCalled();
    expect(spies.scanProactiveSignals).not.toHaveBeenCalled();
    expect(spies.getOncallRoster).not.toHaveBeenCalled();
    expect(spies.triageAndBuildCase).not.toHaveBeenCalled();
    expect(spies.submitCase).not.toHaveBeenCalled();
    expect(spies.proposeKbUpdate).not.toHaveBeenCalled();
  });

  it('4. restricts guest-readonly arbio_list_tickets to listGuestTicketViews only and requires unitId or reservationId', async () => {
    const { client, spies } = await connectTestPair('guest-readonly');

    // Missing both unitId and reservationId must fail closed without invoking either handler
    const missingScope = await client.callTool({
      name: 'arbio_list_tickets',
      arguments: {}
    });
    expect(missingScope.isError).toBe(true);
    expect(getFirstTextContent(missingScope)).toContain('BAD_REQUEST');
    expect(spies.listGuestTicketViews).not.toHaveBeenCalled();
    expect(spies.listStaffTickets).not.toHaveBeenCalled();

    // Scoped guest call must route strictly to listGuestTicketViews and strip hidden events
    const scoped = await client.callTool({
      name: 'arbio_list_tickets',
      arguments: {
        reservationId: TEST_RESERVATION_ID,
        team: 'maintenance' // staff filter ignored for guest-readonly
      }
    });
    expect(scoped.isError).not.toBe(true);
    expect(spies.listGuestTicketViews).toHaveBeenCalledTimes(1);
    expect(spies.listGuestTicketViews).toHaveBeenCalledWith({
      reservationId: TEST_RESERVATION_ID
    });
    expect(spies.listStaffTickets).not.toHaveBeenCalled();

    const views = JSON.parse(getFirstTextContent(scoped)) as GuestTicketStatusView[];
    expect(views).toHaveLength(1);
    expect(views[0]?.ticketId).toBe('tkt-2026-001');
    expect(views[0]?.visibleEvents).toHaveLength(1);
    expect(views[0]?.visibleEvents.every((ev) => ev.guestVisible === true)).toBe(true);
    expect(getFirstTextContent(scoped)).not.toContain('PRIVATE:');
    expect(getFirstTextContent(scoped)).not.toContain('subTickets');

    // unitId-only lookup is also allowed for guest-readonly
    const byUnit = await client.callTool({
      name: 'arbio_list_tickets',
      arguments: { unitId: TEST_UNIT_ID, limit: 5 }
    });
    expect(byUnit.isError).not.toBe(true);
    expect(spies.listGuestTicketViews).toHaveBeenLastCalledWith({
      unitId: TEST_UNIT_ID,
      limit: 5
    });
    expect(spies.listStaffTickets).not.toHaveBeenCalled();
  });

  it('5. allows staff-agent to run ops, triage, submission, and staff ticket listing while denying arbio_propose_kb_update', async () => {
    const { client, spies } = await connectTestPair('staff-agent');

    // Context defaults to staff audience
    const ctxResult = await client.callTool({
      name: 'arbio_resolve_context',
      arguments: { unitId: TEST_UNIT_ID }
    });
    expect(ctxResult.isError).not.toBe(true);
    expect(spies.resolveContext).toHaveBeenCalledWith({
      unitId: TEST_UNIT_ID,
      audience: 'staff'
    });
    const staffCtx = JSON.parse(getFirstTextContent(ctxResult)) as ResolvedUnitContext;
    expect(staffCtx.audience).toBe('staff');
    expect(staffCtx.conflictWarnings).toHaveLength(1);

    // Building occupancy
    const occResult = await client.callTool({
      name: 'arbio_check_building_occupancy',
      arguments: { unitId: TEST_UNIT_ID, windowFrom: '2026-11-28', windowTo: '2026-11-30' }
    });
    expect(occResult.isError).not.toBe(true);
    expect(spies.checkBuildingOccupancy).toHaveBeenCalledTimes(1);
    expect((JSON.parse(getFirstTextContent(occResult)) as BuildingOccupancy).buildingFullNoRelocation).toBe(true);

    // Proactive signals
    const sigResult = await client.callTool({
      name: 'arbio_scan_proactive_signals',
      arguments: { city: 'Berlin', limit: 10 }
    });
    expect(sigResult.isError).not.toBe(true);
    expect(spies.scanProactiveSignals).toHaveBeenCalledWith({ city: 'Berlin', limit: 10 });
    expect((JSON.parse(getFirstTextContent(sigResult)) as ProactiveSignal[])[0]?.kind).toBe('low-battery');

    // On-call roster
    const rosterResult = await client.callTool({
      name: 'arbio_get_oncall_roster',
      arguments: { team: 'maintenance', city: 'Berlin' }
    });
    expect(rosterResult.isError).not.toBe(true);
    expect(spies.getOncallRoster).toHaveBeenCalledWith({ team: 'maintenance', city: 'Berlin' });

    // Triage & build case rejects empty payload with no transcript/summary/messages
    const emptyTriage = await client.callTool({
      name: 'arbio_triage_and_build_case',
      arguments: { unitId: TEST_UNIT_ID }
    });
    expect(emptyTriage.isError).toBe(true);
    expect(getFirstTextContent(emptyTriage)).toContain('BAD_REQUEST');
    expect(spies.triageAndBuildCase).not.toHaveBeenCalled();

    // Triage & build case
    const triageResult = await client.callTool({
      name: 'arbio_triage_and_build_case',
      arguments: {
        unitId: TEST_UNIT_ID,
        reservationId: TEST_RESERVATION_ID,
        transcript: 'Guest: There is no hot water and the radiator is freezing.'
      }
    });
    expect(triageResult.isError).not.toBe(true);
    expect(spies.triageAndBuildCase).toHaveBeenCalledTimes(1);

    // Submit case
    const intake = makeValidCaseIntakePayload();
    const submitResult = await client.callTool({
      name: 'arbio_submit_case',
      arguments: intake as unknown as Record<string, unknown>
    });
    expect(submitResult.isError).not.toBe(true);
    expect(spies.submitCase).toHaveBeenCalledTimes(1);
    expect((JSON.parse(getFirstTextContent(submitResult)) as SubmitCaseResult).created).toBe(true);

    // Staff ticket list calls listStaffTickets ONLY
    const ticketsResult = await client.callTool({
      name: 'arbio_list_tickets',
      arguments: { team: 'guest-support', urgency: 'P1' }
    });
    expect(ticketsResult.isError).not.toBe(true);
    expect(spies.listStaffTickets).toHaveBeenCalledTimes(1);
    expect(spies.listGuestTicketViews).not.toHaveBeenCalled();
    expect((JSON.parse(getFirstTextContent(ticketsResult)) as ParentTicket[])[0]?.subTickets).toHaveLength(1);

    // Denied operator-admin-only tool
    const kbDenied = await client.callTool({
      name: 'arbio_propose_kb_update',
      arguments: {
        ticketId: 'tkt-2026-001',
        unitId: TEST_UNIT_ID,
        title: 'Boiler reset steps',
        proposedContent: 'Check hallway fuse switch #3.',
        rationale: 'Prevents redundant plumber callouts.'
      }
    });
    expect(kbDenied.isError).toBe(true);
    expect(getFirstTextContent(kbDenied)).toContain('FORBIDDEN: tool "arbio_propose_kb_update" requires role operator-admin');
    expect(spies.proposeKbUpdate).not.toHaveBeenCalled();
  });

  it('6. allows operator-admin to invoke arbio_propose_kb_update successfully', async () => {
    const { client, spies } = await connectTestPair('operator-admin');

    const kbResult = await client.callTool({
      name: 'arbio_propose_kb_update',
      arguments: {
        ticketId: 'tkt-2026-001',
        unitId: TEST_UNIT_ID,
        scope: 'unit',
        targetLayer: 'unit',
        title: 'Boiler reset procedure for Torstrasse 42 units',
        proposedContent: 'Check hallway fuse switch #3 before dispatching HVAC vendor.',
        rationale: 'Resolved 3 heating incidents without external plumber dispatch.',
        requestedBy: 'operator-ana'
      }
    });

    expect(kbResult.isError).not.toBe(true);
    expect(spies.proposeKbUpdate).toHaveBeenCalledTimes(1);
    const draft = JSON.parse(getFirstTextContent(kbResult)) as KbUpdateDraft;
    expect(draft.id).toBe('kb-draft-001');
    expect(draft.status).toBe('pending-approval');
    expect(draft.qualityGate.piiClean).toBe(true);
  });

  it('7. enforces role-based audience projection on resource arbio://units/{unitId}/context', async () => {
    const guestPair = await connectTestPair('guest-readonly');
    const staffPair = await connectTestPair('staff-agent');
    const adminPair = await connectTestPair('operator-admin');

    const templates = await guestPair.client.listResourceTemplates();
    expect(templates.resourceTemplates.some((tpl) => tpl.uriTemplate === UNIT_CONTEXT_RESOURCE_TEMPLATE)).toBe(true);

    const listedResources = await guestPair.client.listResources();
    expect(listedResources.resources.some((r) => r.uri === `arbio://units/${TEST_UNIT_ID}/context`)).toBe(true);

    const resourceUri = `arbio://units/${TEST_UNIT_ID}/context`;

    // Guest read -> forced guest audience + stripped staff-private fields
    const guestRead = await guestPair.client.readResource({ uri: resourceUri });
    expect(guestPair.spies.resolveContext).toHaveBeenCalledWith({
      unitId: TEST_UNIT_ID,
      audience: 'guest'
    });
    const guestContent = guestRead.contents[0];
    expect(guestContent && 'text' in guestContent ? guestContent.mimeType : undefined).toBe('application/json');
    const guestJson = JSON.parse(
      guestContent && 'text' in guestContent ? guestContent.text : '{}'
    ) as Record<string, unknown>;
    expect(guestJson['audience']).toBe('guest');
    expect(guestJson['conflictWarnings']).toBeUndefined();
    expect(guestJson['ownerEmail']).toBeUndefined();
    expect(guestJson['smartLockInternals']).toBeUndefined();

    // Staff read -> staff audience preserved with full staff data
    const staffRead = await staffPair.client.readResource({ uri: resourceUri });
    expect(staffPair.spies.resolveContext).toHaveBeenCalledWith({
      unitId: TEST_UNIT_ID,
      audience: 'staff'
    });
    const staffContent = staffRead.contents[0];
    const staffJson = JSON.parse(
      staffContent && 'text' in staffContent ? staffContent.text : '{}'
    ) as ResolvedUnitContext;
    expect(staffJson.audience).toBe('staff');
    expect(staffJson.conflictWarnings).toHaveLength(1);

    // Operator-admin read -> staff audience preserved
    const adminRead = await adminPair.client.readResource({ uri: resourceUri });
    expect(adminPair.spies.resolveContext).toHaveBeenCalledWith({
      unitId: TEST_UNIT_ID,
      audience: 'staff'
    });
    const adminContent = adminRead.contents[0];
    const adminJson = JSON.parse(
      adminContent && 'text' in adminContent ? adminContent.text : '{}'
    ) as ResolvedUnitContext;
    expect(adminJson.audience).toBe('staff');

    // Invalid traversal unitId rejected cleanly without calling handler
    await expect(
      guestPair.client.readResource({ uri: 'arbio://units/unt..evil/context' })
    ).rejects.toThrow(/Invalid unitId/);
  });

  it('8. handles handler exceptions cleanly without leaking stack traces or internal details', async () => {
    const observedErrors: unknown[] = [];
    const { client, spies } = await connectTestPair('staff-agent', {
      onError: (ctx) => {
        observedErrors.push(ctx);
      }
    });

    spies.checkBuildingOccupancy.mockRejectedValueOnce(
      new Error('SQLITE_CANTOPEN at D:\\internal\\secret\\ops.db:42 token=sk-never-leak')
    );

    const unexpectedErr = await client.callTool({
      name: 'arbio_check_building_occupancy',
      arguments: { unitId: TEST_UNIT_ID }
    });
    expect(unexpectedErr.isError).toBe(true);
    const unexpectedText = getFirstTextContent(unexpectedErr);
    expect(unexpectedText).toBe('INTERNAL_ERROR: Tool "arbio_check_building_occupancy" failed to execute');
    expect(unexpectedText).not.toContain('SQLITE_CANTOPEN');
    expect(unexpectedText).not.toContain('sk-never-leak');
    expect(unexpectedText).not.toContain('\n    at ');
    expect(observedErrors).toHaveLength(1);

    spies.checkBuildingOccupancy.mockRejectedValueOnce(
      new ArbioMcpError('UNIT_NOT_FOUND', `Unit ${TEST_UNIT_ID} was not found in ops snapshot`)
    );
    const domainErr = await client.callTool({
      name: 'arbio_check_building_occupancy',
      arguments: { unitId: TEST_UNIT_ID }
    });
    expect(domainErr.isError).toBe(true);
    expect(getFirstTextContent(domainErr)).toBe(
      `UNIT_NOT_FOUND: Unit ${TEST_UNIT_ID} was not found in ops snapshot`
    );

    // Invalid unitId rejected by strict Zod schema before handler runs
    const badInput = await client.callTool({
      name: 'arbio_resolve_context',
      arguments: { unitId: '../etc/passwd' }
    });
    expect(badInput.isError).toBe(true);
    expect(spies.resolveContext).not.toHaveBeenCalled();
  });

  it('9. supports safe stdio startup and fail-closed env role parsing without hanging on import', async () => {
    expect(parseMcpRoleFromEnv({})).toBe('guest-readonly');
    expect(parseMcpRoleFromEnv({ ARBIO_MCP_ROLE: 'staff-agent' })).toBe('staff-agent');
    expect(parseMcpRoleFromEnv({ ARBIO_MCP_ROLE: 'operator-admin' })).toBe('operator-admin');
    expect(() => parseMcpRoleFromEnv({ ARBIO_MCP_ROLE: 'super-root' })).toThrow(/Invalid ARBIO_MCP_ROLE/);

    const { handlers } = createMockHandlers();
    expect(() =>
      createArbioMcpServer({
        role: 'super-root' as McpRole,
        handlers
      })
    ).toThrow();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const running = await startStdioMcpServer({
      role: 'guest-readonly',
      handlers,
      stdin,
      stdout
    });
    expect(running.server.isConnected()).toBe(true);
    await running.close();
    stdin.end();
    stdout.end();
  });

  it('10. sanitizeGuestContext strips ALL StaffUnitContext staff-private keys even if a buggy handler returns a staff context object', async () => {
    const leakyStaffContext: ResolvedUnitContext = {
      unitId: TEST_UNIT_ID,
      audience: 'staff',
      city: 'Berlin',
      summary: 'Guest-safe apartment overview',
      sources: [
        {
          id: 'src-guest',
          title: 'House Guide',
          unitId: TEST_UNIT_ID,
          version: 'v1',
          excerpt: 'Check-out is 11:00.',
          kind: 'house',
          maySpeak: true,
          mayDisplay: true
        },
        {
          id: 'src-staff',
          title: 'Internal Owner Notes',
          unitId: TEST_UNIT_ID,
          version: 'v1',
          excerpt: 'Frau Weiß threshold 300 EUR.',
          kind: 'history',
          maySpeak: false,
          mayDisplay: false
        }
      ],
      operationalNotes: { unit: 'Secret boiler note', property: 'Owner strict' },
      pointOfContacts: [{ firstName: 'Frau', lastName: 'Weiß', email: 'weiss@example.internal', phone: '+49 30 5550100' }],
      ownerConstraints: [{ ownerName: 'Frau Weiß', repairApprovalThresholdEur: 300, requiresPreWorkConsent: true }],
      smartLocks: [{ resourceId: 'sml-1', batteryLevel: 5, lockState: 'locked' }],
      emails: [{ id: 'eml-1', subject: 'Quote 4,380 EUR' }],
      unreadEmails: [{ id: 'eml-2', subject: 'Unread vendor quote' }],
      openJobs: [{ jobId: 101, notes: 'Internal tech note' }],
      recentJobs: [{ jobId: 100, notes: 'Completed internal note' }],
      buildingOccupancy: makeBuildingOccupancy(),
      situations: [{ id: 'S01', title: 'Heating outage' }],
      recentConversations: [{ id: 'conv-1', guestEmail: 'guest@example.com' }],
      activeReservation: { resourceId: 'rsv-active', guest: { email: 'guest@example.com' } },
      nextReservation: { resourceId: 'rsv-next', guest: { email: 'next@example.com' } },
      hierarchy: { city: { city: 'Berlin' }, property: { name: 'Lindenhof' } },
      conflictWarnings: [
        {
          id: 'cnf-1',
          topic: 'heating',
          field: 'boiler',
          winnerSource: 'guest',
          winnerValue: 'F.28',
          supersededSource: 'manual',
          supersededValue: 'ok',
          severity: 'warning',
          summary: 'Internal conflict'
        }
      ],
      ownerEmail: 'weiss@example.internal',
      ownerPhone: '+49 30 5550100',
      ownerApprovalThresholdEur: 300,
      vendorQuotes: [{ vendor: 'Kowalczyk', eur: 4380 }],
      batteryLevel: 5,
      lockState: 'jammed',
      aiObservation: 'Staff-only photo diagnosis',
      precedent: 'Prior boiler replacement quote',
      precedents: ['Prior winter heating claim'],
      facts: {
        wifiName: 'Arbio-Berlin-31',
        ownerConstraints: [{ ownerName: 'Frau Weiß' }],
        buildingOccupancy: { occupiedUnits: 4, totalUnits: 4 },
        batteryLevel: 5,
        lockState: 'unlocked',
        aiObservation: 'Nested AI diagnosis'
      }
    };

    // Direct sanitizeGuestContext check
    const sanitized = sanitizeGuestContext(leakyStaffContext) as Record<string, unknown>;
    expect(sanitized['audience']).toBe('guest');
    expect(sanitized['unitId']).toBe(TEST_UNIT_ID);
    expect(sanitized['city']).toBe('Berlin');
    expect(sanitized['sources']).toHaveLength(1);
    expect(sanitized['facts']).toEqual({ wifiName: 'Arbio-Berlin-31' });

    for (const forbiddenKey of [
      'operationalNotes',
      'pointOfContacts',
      'ownerConstraints',
      'smartLocks',
      'emails',
      'unreadEmails',
      'openJobs',
      'recentJobs',
      'buildingOccupancy',
      'situations',
      'recentConversations',
      'activeReservation',
      'nextReservation',
      'hierarchy',
      'conflictWarnings',
      'ownerEmail',
      'ownerPhone',
      'ownerApprovalThresholdEur',
      'vendorQuotes',
      'batteryLevel',
      'lockState',
      'aiObservation',
      'precedent',
      'precedents'
    ]) {
      expect(sanitized[forbiddenKey], `expected "${forbiddenKey}" to be stripped`).toBeUndefined();
    }

    // End-to-end check through guest-readonly MCP server when buggy handler returns leakyStaffContext
    const { client, spies } = await connectTestPair('guest-readonly');
    spies.resolveContext.mockResolvedValueOnce(leakyStaffContext);

    const res = await client.callTool({
      name: 'arbio_resolve_context',
      arguments: { unitId: TEST_UNIT_ID, audience: 'staff' }
    });
    expect(res.isError).not.toBe(true);
    const rawText = getFirstTextContent(res);
    const parsed = JSON.parse(rawText) as Record<string, unknown>;

    expect(parsed['audience']).toBe('guest');
    expect(parsed['ownerConstraints']).toBeUndefined();
    expect(parsed['smartLocks']).toBeUndefined();
    expect(parsed['unreadEmails']).toBeUndefined();
    expect(parsed['buildingOccupancy']).toBeUndefined();
    expect(parsed['pointOfContacts']).toBeUndefined();
    expect(parsed['operationalNotes']).toBeUndefined();
    expect(parsed['hierarchy']).toBeUndefined();
    expect(rawText).not.toContain('Frau Weiß');
    expect(rawText).not.toContain('4380');
    expect(rawText).not.toContain('Kowalczyk');
    expect(rawText).not.toContain('Staff-only photo diagnosis');
  });
});
