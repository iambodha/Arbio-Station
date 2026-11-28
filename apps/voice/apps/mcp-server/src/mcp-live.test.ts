import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  buildingOccupancySchema,
  caseIntakePayloadSchema,
  guestTicketStatusViewSchema,
  kbUpdateDraftSchema,
  parentTicketSchema,
  proactiveSignalSchema,
  type BuildingOccupancy,
  type CaseIntakePayload,
  type GuestTicketStatusView,
  type KbUpdateDraft,
  type ParentTicket,
  type ProactiveSignal
} from '@arbio-station/voice-contracts';
import {
  createArbioMcpServer,
  type ArbioMcpHandlers,
  type McpRole,
  type OncallRosterResult,
  type SubmitCaseResult
} from './index.js';
import { createLiveArbioMcpHandlers, type LiveArbioMcpContext } from './live-handlers.js';
import { resolveCliConfigFromEnv, resolveCliRoleFromEnv, runLiveStdioMcpCli } from './cli.js';

const SNAPSHOT_SAT_10 = '2026-11-28T10:00:00+01:00';
const LINDENHOF_LOFT_31 = 'unt-a80ad179fd0b';
const LINDENHOF_LOFT_31_RES = 'rsv-3eeb36b503f1';
const LINDENHOF_STUDIO_11 = 'unt-04d1cfc2733a';
const KANALBLICK_12 = 'unt-467bd4d4d64f';

interface ConnectedClient {
  client: Client;
  close: () => Promise<void>;
}

const activeClosers: Array<() => Promise<void>> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeClosers.length > 0) {
    const close = activeClosers.pop();
    if (close) {
      await close().catch(() => undefined);
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function connectLiveClient(
  role: McpRole,
  handlers: ArbioMcpHandlers
): Promise<ConnectedClient> {
  const server = createArbioMcpServer({ role, handlers });
  const client = new Client({
    name: `arbio-mcp-live-test-${role}`,
    version: '0.1.0'
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const close = async (): Promise<void> => {
    await Promise.allSettled([client.close(), server.close()]);
  };
  activeClosers.push(close);

  return { client, close };
}

function getFirstTextContent(result: unknown): string {
  const rawContent =
    result !== null && typeof result === 'object' && 'content' in result
      ? (result as { content?: unknown }).content
      : undefined;
  const items = Array.isArray(rawContent) ? rawContent : [];
  const first = items[0] as { type?: string; text?: string } | undefined;
  expect(first?.type).toBe('text');
  return first?.text ?? '';
}

function createSharedLiveContext(): LiveArbioMcpContext {
  return createLiveArbioMcpHandlers({ allowLiveTriage: false });
}

async function submitS01HeatingCase(staffClient: Client): Promise<{
  intake: CaseIntakePayload;
  submitted: SubmitCaseResult;
}> {
  const triageRes = await staffClient.callTool({
    name: 'arbio_triage_and_build_case',
    arguments: {
      unitId: LINDENHOF_LOFT_31,
      reservationId: LINDENHOF_LOFT_31_RES,
      channel: 'voice',
      reporter: 'guest',
      language: 'en',
      localTime: SNAPSHOT_SAT_10,
      situationId: 'S01',
      attemptedSteps: ['Pressed boiler reset button once as described in house guide'],
      messages: [
        {
          speaker: 'guest',
          text: 'Hello, the Vaillant gas boiler shows error F.28 since last night. We have no heating and no hot water in the flat, it is 15 degrees and we are staying with our two-year-old toddler.'
        },
        {
          speaker: 'guest',
          text: 'We already tried resetting the boiler once, and F.28 came straight back. One small electric heater is not enough for the bedroom under the roof.'
        }
      ]
    }
  });

  expect(triageRes.isError).not.toBe(true);
  const intake = caseIntakePayloadSchema.parse(JSON.parse(getFirstTextContent(triageRes)));

  const submitRes = await staffClient.callTool({
    name: 'arbio_submit_case',
    arguments: intake as unknown as Record<string, unknown>
  });

  expect(submitRes.isError).not.toBe(true);
  const submitted = JSON.parse(getFirstTextContent(submitRes)) as SubmitCaseResult;
  expect(() => parentTicketSchema.parse(submitted.ticket)).not.toThrow();

  return { intake, submitted };
}

describe('Arbio MCP Server — Live Wiring against fixtures/arbio_data', () => {
  it('1. staff-agent: arbio_check_building_occupancy on unt-a80ad179fd0b returns real Lindenhof 4/4 occupied (buildingFullNoRelocation: true)', async () => {
    const live = createSharedLiveContext();
    const { client } = await connectLiveClient('staff-agent', live.handlers);

    const res = await client.callTool({
      name: 'arbio_check_building_occupancy',
      arguments: {
        unitId: LINDENHOF_LOFT_31,
        asOf: SNAPSHOT_SAT_10
      }
    });

    expect(res.isError).not.toBe(true);
    const occ: BuildingOccupancy = buildingOccupancySchema.parse(
      JSON.parse(getFirstTextContent(res))
    );

    expect(occ.propertyId).toBe('prp-0efd576848a5');
    expect(occ.city).toBe('Berlin');
    expect(occ.totalUnits).toBe(4);
    expect(occ.occupiedUnits).toBe(4);
    expect(occ.occupancyRate).toBe(1);
    expect(occ.freeSameBuildingUnits).toEqual([]);
    expect(occ.buildingFullNoRelocation).toBe(true);
    expect(occ.reason).toContain('4/4');

    // Unknown unit returns clean domain error without leaking stack trace
    const unknownRes = await client.callTool({
      name: 'arbio_check_building_occupancy',
      arguments: { unitId: 'unt-does-not-exist' }
    });
    expect(unknownRes.isError).toBe(true);
    expect(getFirstTextContent(unknownRes)).toContain('UNIT_NOT_FOUND');
  });

  it('2. staff-agent: arbio_scan_proactive_signals finds S02 (9% lock battery) and S08 (double booking)', async () => {
    const live = createSharedLiveContext();
    const { client } = await connectLiveClient('staff-agent', live.handlers);

    const res = await client.callTool({
      name: 'arbio_scan_proactive_signals',
      arguments: { asOf: SNAPSHOT_SAT_10 }
    });

    expect(res.isError).not.toBe(true);
    const signals = JSON.parse(getFirstTextContent(res)) as ProactiveSignal[];
    expect(signals.length).toBeGreaterThanOrEqual(7);
    for (const sig of signals) {
      expect(() => proactiveSignalSchema.parse(sig)).not.toThrow();
    }

    const s02 = signals.find(
      (s) => s.kind === 'low-battery' && s.unitId === LINDENHOF_STUDIO_11
    );
    expect(s02).toBeDefined();
    expect(s02!.situationId).toBe('S02');
    expect(s02!.summary).toContain('9%');
    expect(s02!.evidenceIds).toContain('sml-a8eb8ee4c426');

    const s08 = signals.find(
      (s) => s.kind === 'double-booking' && s.unitId === KANALBLICK_12
    );
    expect(s08).toBeDefined();
    expect(s08!.situationId).toBe('S08');
    expect(s08!.suggestedTeam).toBe('central-ops');

    // City filter works (Vienna/Wien normalization)
    const viennaRes = await client.callTool({
      name: 'arbio_scan_proactive_signals',
      arguments: { city: 'Vienna', asOf: SNAPSHOT_SAT_10 }
    });
    expect(viennaRes.isError).not.toBe(true);
    const viennaSignals = JSON.parse(getFirstTextContent(viennaRes)) as ProactiveSignal[];
    expect(viennaSignals.length).toBeGreaterThan(0);
    expect(viennaSignals.some((s) => s.situationId === 'S10')).toBe(true);
    expect(viennaSignals.some((s) => s.situationId === 'S02')).toBe(false);
  });

  it('3. staff-agent: arbio_get_oncall_roster on Sat Nov 28 10:00 Berlin returns Sophie Wendt for property-management and Lena for guest-support', async () => {
    const live = createSharedLiveContext();
    const { client } = await connectLiveClient('staff-agent', live.handlers);

    // Filtered query for property-management in Berlin
    const pmRes = await client.callTool({
      name: 'arbio_get_oncall_roster',
      arguments: {
        team: 'property-management',
        city: 'Berlin',
        at: SNAPSHOT_SAT_10
      }
    });
    expect(pmRes.isError).not.toBe(true);
    const pmRoster = JSON.parse(getFirstTextContent(pmRes)) as OncallRosterResult;
    expect(pmRoster.team).toBe('property-management');
    expect(pmRoster.city).toBe('Berlin');
    expect(pmRoster.members[0]?.name).toBe('Sophie Wendt');
    expect(pmRoster.members[0]?.shiftStatus).toBe('on-call');

    // Filtered query for guest-support in Berlin
    const gsRes = await client.callTool({
      name: 'arbio_get_oncall_roster',
      arguments: {
        team: 'guest-support',
        city: 'Berlin',
        at: SNAPSHOT_SAT_10
      }
    });
    expect(gsRes.isError).not.toBe(true);
    const gsRoster = JSON.parse(getFirstTextContent(gsRes)) as OncallRosterResult;
    expect(gsRoster.team).toBe('guest-support');
    expect(gsRoster.members[0]?.name).toBe('Lena Hartmann');
    expect(gsRoster.members[0]?.shiftStatus).toBe('on-duty');
    // Language speaker lookup enriches guest-support notes
    expect(gsRoster.members[0]?.notes).toContain('Nadia Rossi');

    // Full Berlin roster (no team filter) includes both Sophie Wendt and Lena Hartmann
    const allBerlinRes = await client.callTool({
      name: 'arbio_get_oncall_roster',
      arguments: {
        city: 'Berlin',
        at: SNAPSHOT_SAT_10
      }
    });
    expect(allBerlinRes.isError).not.toBe(true);
    const allBerlin = JSON.parse(getFirstTextContent(allBerlinRes)) as OncallRosterResult;
    const pmMember = allBerlin.members.find((m) => m.team === 'property-management');
    const gsMember = allBerlin.members.find((m) => m.team === 'guest-support');
    expect(pmMember?.name).toBe('Sophie Wendt');
    expect(gsMember?.name).toBe('Lena Hartmann');
  });

  it('4. staff-agent: arbio_triage_and_build_case -> arbio_submit_case creates a real Parent Ticket + blocked maintenance Baby Ticket (owner-relations blocks maintenance on S01), then arbio_list_tickets retrieves it', async () => {
    const live = createSharedLiveContext();
    const { client: staffClient } = await connectLiveClient('staff-agent', live.handlers);

    const { intake, submitted } = await submitS01HeatingCase(staffClient);

    // Honest deterministic provenance
    expect(intake.triageProvenance?.live).toBe(false);
    expect(intake.case.unitId).toBe(LINDENHOF_LOFT_31);
    expect(intake.case.city).toBe('Berlin');
    expect(intake.case.category).toBe('heating-hot-water');
    expect(['P0', 'P1']).toContain(intake.case.urgency.level);
    expect(intake.case.urgency.modifiers).toContain('building-full-no-relocation');
    expect(intake.buildingOccupancy?.occupiedUnits).toBe(4);
    expect(intake.buildingOccupancy?.totalUnits).toBe(4);
    expect(intake.buildingOccupancy?.buildingFullNoRelocation).toBe(true);

    // Verify S01 owner-relations -> maintenance blocking chain in draft
    const ownerDraft = intake.subTicketDrafts.find((s) => s.team === 'owner-relations');
    const maintDraft = intake.subTicketDrafts.find((s) => s.team === 'maintenance');
    expect(ownerDraft).toBeDefined();
    expect(ownerDraft!.requiredBeforeExecution).toBe(true);
    expect(maintDraft).toBeDefined();
    expect(maintDraft!.blockedByKeys).toContain('owner-relations');

    // Verify submitted Parent Ticket + persisted blocked Baby Ticket
    expect(submitted.created).toBe(true);
    expect(submitted.deduplicated).toBe(false);
    expect(submitted.ticket.team).toBe('guest-support');
    expect(submitted.ticket.unitId).toBe(LINDENHOF_LOFT_31);

    const ownerSub = submitted.ticket.subTickets.find((s) => s.team === 'owner-relations');
    const maintSub = submitted.ticket.subTickets.find((s) => s.team === 'maintenance');
    expect(ownerSub).toBeDefined();
    expect(ownerSub!.status).toBe('open');
    expect(maintSub).toBeDefined();
    expect(maintSub!.status).toBe('blocked');
    expect(maintSub!.waitingOn).toBe('owner');
    expect(maintSub!.blockedByIds).toContain(ownerSub!.id);

    // Idempotent re-submission deduplicates cleanly
    const resubRes = await staffClient.callTool({
      name: 'arbio_submit_case',
      arguments: intake as unknown as Record<string, unknown>
    });
    expect(resubRes.isError).not.toBe(true);
    const resubmitted = JSON.parse(getFirstTextContent(resubRes)) as SubmitCaseResult;
    expect(resubmitted.created).toBe(false);
    expect(resubmitted.deduplicated).toBe(true);
    expect(resubmitted.ticket.id).toBe(submitted.ticket.id);

    // Retrieve ticket via arbio_list_tickets (both unfiltered and specialist team filter)
    const listRes = await staffClient.callTool({
      name: 'arbio_list_tickets',
      arguments: { unitId: LINDENHOF_LOFT_31 }
    });
    expect(listRes.isError).not.toBe(true);
    const tickets = JSON.parse(getFirstTextContent(listRes)) as ParentTicket[];
    expect(tickets).toHaveLength(1);
    expect(tickets[0]!.id).toBe(submitted.ticket.id);
    expect(tickets[0]!.subTickets.some((s) => s.team === 'maintenance' && s.status === 'blocked')).toBe(
      true
    );

    const maintFilterRes = await staffClient.callTool({
      name: 'arbio_list_tickets',
      arguments: { team: 'maintenance' }
    });
    expect(maintFilterRes.isError).not.toBe(true);
    const maintFiltered = JSON.parse(getFirstTextContent(maintFilterRes)) as ParentTicket[];
    expect(maintFiltered.map((t) => t.id)).toContain(submitted.ticket.id);
  });

  it('5. guest-readonly: arbio_resolve_context on unt-a80ad179fd0b (even with audience: "staff") returns ONLY guest-safe info and arbio_list_tickets returns ONLY guestVisible views', async () => {
    const live = createSharedLiveContext();
    const { client: staffClient } = await connectLiveClient('staff-agent', live.handlers);
    const { client: guestClient } = await connectLiveClient('guest-readonly', live.handlers);

    // Submit S01 ticket via staff so guest ticket list has a real ticket with internal & guest events
    const { submitted } = await submitS01HeatingCase(staffClient);

    // Guest attempts audience escalation to 'staff' -> MUST coerce to 'guest' and strip all staff-private data
    const ctxRes = await guestClient.callTool({
      name: 'arbio_resolve_context',
      arguments: {
        unitId: LINDENHOF_LOFT_31,
        audience: 'staff',
        query: 'boiler heating F.28'
      }
    });
    expect(ctxRes.isError).not.toBe(true);
    const rawCtxText = getFirstTextContent(ctxRes);
    const parsedCtx = JSON.parse(rawCtxText) as Record<string, unknown>;

    expect(parsedCtx['audience']).toBe('guest');
    expect(parsedCtx['unitId']).toBe(LINDENHOF_LOFT_31);
    expect(parsedCtx['conflictWarnings']).toBeUndefined();
    expect(parsedCtx['ownerConstraints']).toBeUndefined();
    expect(parsedCtx['emails']).toBeUndefined();
    expect(parsedCtx['smartLocks']).toBeUndefined();

    // Strict zero-leak assertions against all staff-private secrets
    for (const forbidden of [
      'Frau Weiß',
      'lindenhof-grundbesitz.example',
      '23125 724',
      '300 EUR',
      '4,380',
      '4.380',
      'Kowalczyk',
      'conflictWarnings',
      'batteryLevel',
      'Sophie'
    ]) {
      expect(rawCtxText, `guest context leaked "${forbidden}"`).not.toContain(forbidden);
    }

    // Guest resource read on arbio://units/{unitId}/context also enforces guest projection
    const listedResources = await guestClient.listResources();
    expect(listedResources.resources).toHaveLength(10);
    expect(
      listedResources.resources.some(
        (r) => r.uri === `arbio://units/${LINDENHOF_LOFT_31}/context`
      )
    ).toBe(true);
    expect(JSON.stringify(listedResources.resources)).not.toContain('Frau Weiß');

    const resourceRead = await guestClient.readResource({
      uri: `arbio://units/${LINDENHOF_LOFT_31}/context`
    });
    const resourceText =
      resourceRead.contents[0] && 'text' in resourceRead.contents[0]
        ? resourceRead.contents[0].text
        : '';
    expect(JSON.parse(resourceText)['audience']).toBe('guest');
    expect(resourceText).not.toContain('Frau Weiß');
    expect(resourceText).not.toContain('300 EUR');
    expect(resourceText).not.toContain('4.380');
    expect(resourceText).not.toContain('conflictWarnings');

    // Guest ticket list returns ONLY GuestTicketStatusView[] with guestVisible === true events
    const guestTicketsRes = await guestClient.callTool({
      name: 'arbio_list_tickets',
      arguments: {
        unitId: LINDENHOF_LOFT_31,
        reservationId: LINDENHOF_LOFT_31_RES
      }
    });
    expect(guestTicketsRes.isError).not.toBe(true);
    const guestTicketsRaw = getFirstTextContent(guestTicketsRes);
    const guestViews = JSON.parse(guestTicketsRaw) as GuestTicketStatusView[];

    expect(guestViews).toHaveLength(1);
    const view = guestTicketStatusViewSchema.parse(guestViews[0]);
    expect(view.ticketId).toBe(submitted.ticket.id);
    expect(view.visibleEvents.length).toBeGreaterThanOrEqual(1);
    for (const ev of view.visibleEvents) {
      expect(ev.guestVisible).toBe(true);
    }
    expect(guestTicketsRaw).not.toContain('subTickets');
    expect(guestTicketsRaw).not.toContain('owner-relations');
    expect(guestTicketsRaw).not.toContain('Frau Weiß');
    expect(guestTicketsRaw).not.toContain('4380');
    expect(guestTicketsRaw).not.toContain('300 EUR');

    // Guest is denied staff-only tools
    const denied = await guestClient.callTool({
      name: 'arbio_check_building_occupancy',
      arguments: { unitId: LINDENHOF_LOFT_31 }
    });
    expect(denied.isError).toBe(true);
    expect(getFirstTextContent(denied)).toContain('FORBIDDEN');
  });

  it('6. operator-admin: arbio_propose_kb_update creates a PII-gated pending-approval KB draft on the submitted ticket', async () => {
    const live = createSharedLiveContext();
    const { client: staffClient } = await connectLiveClient('staff-agent', live.handlers);
    const { client: adminClient } = await connectLiveClient('operator-admin', live.handlers);

    const { submitted } = await submitS01HeatingCase(staffClient);

    // Staff-agent is forbidden from proposing KB updates
    const staffDenied = await staffClient.callTool({
      name: 'arbio_propose_kb_update',
      arguments: {
        ticketId: submitted.ticket.id,
        unitId: LINDENHOF_LOFT_31,
        title: 'Gastherme F.28 escalation guidance',
        proposedContent:
          'When a Vaillant gas boiler repeats error F.28 within one hour of a single reset, escalate to heating maintenance immediately instead of repeating resets.',
        rationale: 'Prevents repeated ineffective resets during winter outages.'
      }
    });
    expect(staffDenied.isError).toBe(true);
    expect(getFirstTextContent(staffDenied)).toContain('FORBIDDEN');

    // Operator-admin creates a clean, reusable KB update draft -> pending-approval + piiClean: true
    const cleanKbRes = await adminClient.callTool({
      name: 'arbio_propose_kb_update',
      arguments: {
        ticketId: submitted.ticket.id,
        unitId: LINDENHOF_LOFT_31,
        scope: 'unit',
        targetLayer: 'unit',
        title: 'Vaillant Gastherme recurring F.28 triage rule',
        proposedContent:
          'If a Vaillant ecoTEC gas boiler returns error F.28 within one hour after one guest reset, do not repeat resets; schedule qualified heating inspection and verify auxiliary electric heaters.',
        rationale: 'Recurring F.28 indicates an ignition electrode hardware fault.',
        requestedBy: 'operator-ana'
      }
    });
    expect(cleanKbRes.isError).not.toBe(true);
    const cleanDraft: KbUpdateDraft = kbUpdateDraftSchema.parse(
      JSON.parse(getFirstTextContent(cleanKbRes))
    );
    expect(cleanDraft.ticketId).toBe(submitted.ticket.id);
    expect(cleanDraft.unitId).toBe(LINDENHOF_LOFT_31);
    expect(cleanDraft.status).toBe('pending-approval');
    expect(cleanDraft.qualityGate.piiClean).toBe(true);
    expect(cleanDraft.qualityGate.passed).toBe(true);

    // Operator-admin proposing PII/quote content is flagged by the hard PII gate (still pending-approval, blocked from approval)
    const leakyKbRes = await adminClient.callTool({
      name: 'arbio_propose_kb_update',
      arguments: {
        ticketId: submitted.ticket.id,
        unitId: LINDENHOF_LOFT_31,
        title: 'Boiler replacement approval contact',
        proposedContent:
          'Call Frau Weiß at kontakt@lindenhof-grundbesitz.example before approving any quote over 300 EUR such as the 4,380 EUR Vaillant offer.',
        rationale: 'Testing PII gate enforcement.'
      }
    });
    expect(leakyKbRes.isError).not.toBe(true);
    const leakyDraft: KbUpdateDraft = kbUpdateDraftSchema.parse(
      JSON.parse(getFirstTextContent(leakyKbRes))
    );
    expect(leakyDraft.status).toBe('pending-approval');
    expect(leakyDraft.qualityGate.piiClean).toBe(false);
    expect(leakyDraft.qualityGate.passed).toBe(false);

    // Unknown ticket returns clean TICKET_NOT_FOUND domain error
    const missingTicketRes = await adminClient.callTool({
      name: 'arbio_propose_kb_update',
      arguments: {
        ticketId: 'tkt_does_not_exist',
        unitId: LINDENHOF_LOFT_31,
        title: 'Missing ticket test',
        proposedContent:
          'Verify boiler reset procedure before dispatching technician on cold weather days.',
        rationale: 'Error handling verification.'
      }
    });
    expect(missingTicketRes.isError).toBe(true);
    expect(getFirstTextContent(missingTicketRes)).toContain('TICKET_NOT_FOUND');
  });

  it('7. cli entrypoint env resolution & stdio startup honor MCP_ROLE, DATA_DIR, and never print secrets', async () => {
    expect(resolveCliRoleFromEnv({})).toBe('guest-readonly');
    expect(resolveCliRoleFromEnv({ MCP_ROLE: 'staff-agent' })).toBe('staff-agent');
    expect(resolveCliRoleFromEnv({ ARBIO_MCP_ROLE: 'operator-admin', MCP_ROLE: 'staff-agent' })).toBe(
      'operator-admin'
    );
    expect(() => resolveCliRoleFromEnv({ MCP_ROLE: 'invalid-role' })).toThrow(/Invalid ARBIO_MCP_ROLE/);

    const tempDir = mkdtempSync(join(tmpdir(), 'arbio-mcp-cli-'));
    tempDirs.push(tempDir);

    const fakeGoogleSecret = 'test-google-secret-placeholder-1234567890';
    const fakeSystemOneSecret = 'test-systemone-token-placeholder-9876543210';

    const cfg = resolveCliConfigFromEnv({
      MCP_ROLE: 'staff-agent',
      DATA_DIR: tempDir,
      SYSTEM_ONE_BACKEND: 'deterministic',
      SYSTEM_ONE_URL: 'http://127.0.0.1:8091',
      SYSTEM_ONE_API_KEY: fakeSystemOneSecret,
      GEMINI_DECISION_MODEL: 'gemini-3.1-flash-lite',
      GOOGLE_API_KEY: fakeGoogleSecret
    });

    expect(cfg.role).toBe('staff-agent');
    expect(cfg.handlerOptions.ticketDataDir).toBe(join(tempDir, 'tickets'));
    expect(cfg.handlerOptions.triageConfig?.backend).toBe('deterministic');
    expect(cfg.handlerOptions.triageConfig?.decisionModel).toBe('gemini-3.1-flash-lite');

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let stderrOutput = '';
    let stdoutOutput = '';
    stderr.on('data', (chunk: Buffer) => {
      stderrOutput += chunk.toString('utf8');
    });
    stdout.on('data', (chunk: Buffer) => {
      stdoutOutput += chunk.toString('utf8');
    });

    const running = await runLiveStdioMcpCli({
      env: {
        MCP_ROLE: 'staff-agent',
        DATA_DIR: tempDir,
        SYSTEM_ONE_BACKEND: 'deterministic',
        SYSTEM_ONE_API_KEY: fakeSystemOneSecret,
        GOOGLE_API_KEY: fakeGoogleSecret
      },
      stdin,
      stdout,
      stderr,
      allowLiveTriage: false
    });
    activeClosers.push(async () => {
      await running.close();
      stdin.end();
      stdout.end();
      stderr.end();
    });

    expect(running.server.isConnected()).toBe(true);
    expect(running.role).toBe('staff-agent');
    expect(stdoutOutput).toBe('');
    expect(stderrOutput).toContain('role=staff-agent');
    expect(stderrOutput).not.toContain(fakeGoogleSecret);
    expect(stderrOutput).not.toContain(fakeSystemOneSecret);
  });
});
