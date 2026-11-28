import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BuildingOccupancy,
  CaseDraftSnapshot,
  ExecutionTraceStep,
  GuestTicketStatusView,
  KbUpdateDraft,
  ParentTicket,
  ProactiveSignal
} from '@arbio-station/voice-protocol';
import {
  decodeServerEventFrame,
  parseActionApproveResponse,
  parseCaseDraftResponse,
  parseKbDraftResponse,
  parseProactiveScanResponse,
  parseReplayResponse,
  parseServerEvent,
  parseSessionSnapshot,
  parseSituationListResponse,
  parseTicketListResponse,
  parseTraceListResponse,
  parseUnitCatalog
} from '@arbio-station/voice-client/lib/protocol';
import { createSession, fetchSessionTrace, fetchTickets, updateCaseDraft } from '@arbio-station/voice-client/lib/api';
import { clientReducer, initialClientState, reduceServerEvent } from '@arbio-station/voice-client/lib/sessionReducer';
import {
  STAGE_ORDER,
  formatDurationMs,
  safeJsonPreview,
  summarizeStageNodes
} from './WorkflowTraceCanvas';
import {
  DEFAULT_UNIT_OPTIONS,
  partitionUnitCatalog
} from './SessionCreationForm';
import {
  MAX_CASE_PHOTO_BYTES,
  filterGuestVisibleEvents,
  formatGuestTicketStatus,
  projectGuestSafePhotos,
  validateCasePhotoFile
} from './CaseReviewCard';
import {
  DEFAULT_ARBIO_SCENARIOS,
  canApproveKbDraft,
  canRejectKbDraft,
  formatBuildingOccupancyBanner,
  formatOwnerShiftLabel,
  formatProvenanceBadge,
  getActionApprovalState,
  isSubTicketBlocked,
  urgencyBadgeMeta
} from './TicketsPanel';

const ISO_NOW = '2026-11-28T15:00:00.000Z';

function sampleCaseDraft(): CaseDraftSnapshot {
  return {
    sessionId: 'sess-lindenhof-1',
    unitId: 'unt-a80ad179fd0b',
    reservationId: 'res-loft31-active',
    category: 'heating-hot-water',
    summary: 'Boiler shows error F.28 and radiators are cold.',
    facts: [
      { key: 'errorCode', value: 'F.28', source: 'guest-said' },
      { key: 'room', value: 'bathroom', source: 'guest-said' }
    ],
    attemptedSteps: ['Checked thermostat setting'],
    photos: [
      {
        id: 'photo-1',
        caption: 'Vaillant boiler display showing F.28',
        aiObservation: 'Staff-only: ignition fault, pressure gauge near 0.4 bar'
      }
    ],
    openQuestions: [],
    buildingOccupancy: {
      buildingId: 'bld-lindenhof',
      buildingName: 'Lindenhof',
      city: 'Berlin',
      totalUnits: 4,
      occupiedUnits: 4,
      freeSameBuildingUnits: [],
      freeSameCityUnits: ['unt-other-berlin'],
      occupancyRate: 1,
      buildingFullNoRelocation: true,
      evaluatedAt: ISO_NOW,
      windowFrom: '2026-11-28',
      windowTo: '2026-11-30',
      reason: 'All 4 Lindenhof units are booked tonight.'
    },
    conflictWarnings: [
      {
        id: 'cw-1',
        topic: 'keybox-code',
        field: 'keyboxCode',
        winnerSource: 'units.json',
        winnerValue: '2580',
        supersededSource: 'stale-kb',
        supersededValue: '1937',
        severity: 'warning',
        summary: 'Live units.json overrides stale house guide code.'
      }
    ],
    status: 'ready-for-review',
    updatedAt: ISO_NOW
  };
}

function sampleGuestTicket(): GuestTicketStatusView {
  return {
    ticketId: 'tkt-1001',
    title: 'Heating outage (F.28) — Loft 31',
    status: 'in-progress',
    urgencyLevel: 'P0',
    guestStatus: 'An emergency heating technician is dispatched for today, 16:00–17:00.',
    updatedAt: ISO_NOW,
    dueBy: '2026-11-28T17:00:00.000Z',
    visibleEvents: [
      {
        at: ISO_NOW,
        actor: 'arbio-station',
        kind: 'guest-update',
        text: 'We escalated your heating issue to our emergency technician.',
        guestVisible: true
      }
    ]
  };
}

function sampleParentTicket(): ParentTicket {
  return {
    id: 'tkt-1001',
    title: 'Boiler F.28 — Lindenhof Loft 31',
    caseIds: ['case-1'],
    unitId: 'unt-a80ad179fd0b',
    reservationId: 'res-loft31-active',
    city: 'Berlin',
    scope: 'unit',
    team: 'guest-support',
    owner: 'Anna',
    status: 'triaged',
    urgency: {
      level: 'P0',
      baseLevel: 'P1',
      modifiers: ['cold-season', 'building-full-no-relocation'],
      reason: 'No heating in winter and building is 100% occupied.'
    },
    dueBy: '2026-11-28T16:30:00.000Z',
    guestStatus: 'Emergency technician requested.',
    proposedActions: [
      {
        id: 'act-parent-1',
        type: 'message-guest',
        team: 'guest-support',
        risk: 'needs-approval',
        status: 'proposed',
        label: 'Send guest ETA update',
        draft: 'Hi, our technician is confirmed for 16:00 today.'
      }
    ],
    linkedTicketIds: [],
    timeline: [
      {
        at: ISO_NOW,
        actor: 'arbio-station',
        kind: 'created',
        text: 'Ticket created from voice session.',
        guestVisible: false
      }
    ],
    subTickets: [
      {
        id: 'sub-1',
        parentTicketId: 'tkt-1001',
        key: 'owner-approval',
        team: 'owner-relations',
        title: 'Confirm emergency repair budget',
        summary: 'Above 300 EUR owner auto-approval limit.',
        owner: 'Jonas',
        ownerShiftStatus: 'on-duty',
        status: 'open',
        urgency: 'P0',
        blockedByIds: [],
        proposedActions: [
          {
            id: 'act-sub-1',
            type: 'inform-owner',
            team: 'owner-relations',
            risk: 'needs-approval',
            status: 'proposed',
            label: 'Request owner repair approval',
            draft: 'Requesting approval for emergency boiler repair (~450 EUR).'
          }
        ],
        evidenceRefs: ['owners.json:threshold=300'],
        notes: [],
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW
      },
      {
        id: 'sub-2',
        parentTicketId: 'tkt-1001',
        key: 'dispatch-plumber',
        team: 'maintenance',
        title: 'Dispatch heating technician',
        summary: 'Blocked until owner approval is recorded.',
        owner: 'Sophie Wendt',
        ownerShiftStatus: 'on-call',
        status: 'blocked',
        urgency: 'P0',
        blockedByIds: ['sub-1'],
        proposedActions: [],
        evidenceRefs: ['boiler:F.28'],
        notes: [],
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW
      }
    ],
    buildingOccupancy: sampleCaseDraft().buildingOccupancy,
    conflictWarnings: sampleCaseDraft().conflictWarnings,
    needsHumanTriage: false,
    triageProvenance: {
      engine: 'gemini-triage',
      model: 'gemini-2.5-flash',
      live: true,
      latencyMs: 640
    },
    situationId: 'S01',
    replayedEventCount: 0,
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW
  };
}

function sampleProactiveSignal(): ProactiveSignal {
  return {
    id: 'sig-lock-9pct',
    kind: 'low-battery',
    severity: 'P1',
    unitId: 'unt-04d1cfc2733a',
    buildingId: 'bld-lindenhof',
    title: 'Smart lock battery at 9% — Studio 11',
    summary: 'Nuki lock battery critically low before incoming check-in.',
    evidenceIds: ['smartlock:nuki-studio11'],
    suggestedTeam: 'local-ops',
    situationId: 'S02',
    detectedAt: ISO_NOW
  };
}

function sampleKbDraft(overrides: Partial<KbUpdateDraft> = {}): KbUpdateDraft {
  return {
    id: 'kb-draft-1',
    ticketId: 'tkt-1001',
    unitId: 'unt-a80ad179fd0b',
    scope: 'unit',
    title: 'Vaillant F.28 pressure reset procedure',
    proposedContent: 'Verify system pressure is 1.2–1.8 bar before pressing the reset button once.',
    targetLayer: 'unit',
    rationale: 'Prevent unnecessary vendor callouts for minor pressure drops.',
    qualityGate: {
      passed: true,
      piiClean: true,
      contradictionFree: true,
      confidence: 0.92,
      engine: 'deterministic-gate',
      notes: []
    },
    status: 'pending-approval',
    createdAt: ISO_NOW,
    ...overrides
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('protocol extensions for voice-to-ticket', () => {
  it('parses optional reservationId on SessionSnapshot', () => {
    const parsed = parseSessionSnapshot({
      id: 'sess-1',
      unitId: 'unt-a80ad179fd0b',
      reservationId: 'res-loft31-active',
      createdAt: ISO_NOW,
      status: 'active',
      mode: 'ai',
      modeEpoch: 0,
      version: 1,
      language: 'en',
      humanLanguage: 'de',
      transport: 'local',
      participants: [],
      transcript: [],
      cards: [],
      gaps: [],
      providers: [],
      demo: false
    });
    expect(parsed.reservationId).toBe('res-loft31-active');
  });

  it('decodes case_draft and ticket_status server WebSocket events', () => {
    const draftEvent = decodeServerEventFrame(JSON.stringify({ type: 'case_draft', draft: sampleCaseDraft() }));
    expect(draftEvent?.type).toBe('case_draft');
    if (draftEvent?.type === 'case_draft') {
      expect(draftEvent.draft.unitId).toBe('unt-a80ad179fd0b');
      expect(draftEvent.draft.facts).toHaveLength(2);
    }

    const ticketEvent = decodeServerEventFrame(JSON.stringify({ type: 'ticket_status', tickets: [sampleGuestTicket()] }));
    expect(ticketEvent?.type).toBe('ticket_status');
    if (ticketEvent?.type === 'ticket_status') {
      expect(ticketEvent.tickets[0]?.ticketId).toBe('tkt-1001');
    }
  });

  it('parses tickets, proactive signals, KB drafts, units, situations, approvals, and replay responses', () => {
    const ticket = sampleParentTicket();
    const kbDraft = sampleKbDraft();
    const signal = sampleProactiveSignal();

    expect(parseUnitCatalog({ units: DEFAULT_UNIT_OPTIONS })).toHaveLength(5);
    expect(parseCaseDraftResponse({ draft: sampleCaseDraft(), tickets: [sampleGuestTicket()] }).tickets).toHaveLength(1);
    expect(parseTicketListResponse({ tickets: [ticket], kbDrafts: [kbDraft] }).tickets[0]?.subTickets).toHaveLength(2);
    expect(parseProactiveScanResponse({ signals: [signal] }).signals[0]?.kind).toBe('low-battery');
    expect(
      parseSituationListResponse({
        situations: [{ id: 'S01', title: 'Boiler F.28', whatIsGoingOn: 'No heat', whatCanStillHappenCount: 3, unitIds: ['unt-a80ad179fd0b'] }]
      }).situations[0]?.id
    ).toBe('S01');
    expect(
      parseActionApproveResponse({
        ticket,
        action: ticket.proposedActions[0]!,
        unblockedSubTicketIds: ['sub-2']
      }).unblockedSubTicketIds
    ).toEqual(['sub-2']);
    expect(
      parseReplayResponse({
        ticket,
        replayedEvent: 'Technician delayed 45 minutes',
        remainingEvents: 2
      }).remainingEvents
    ).toBe(2);
    expect(parseKbDraftResponse({ kbDraft }).kbDraft.id).toBe('kb-draft-1');
  });
});

describe('sessionReducer voice-to-ticket events', () => {
  it('stores case_draft and ticket_status updates via reduceServerEvent', () => {
    const draft = sampleCaseDraft();
    const guestTicket = sampleGuestTicket();

    const afterDraft = reduceServerEvent(initialClientState, { type: 'case_draft', draft });
    expect(afterDraft.caseDraft?.summary).toContain('F.28');

    const afterTickets = reduceServerEvent(afterDraft, { type: 'ticket_status', tickets: [guestTicket] });
    expect(afterTickets.guestTickets).toHaveLength(1);
    expect(afterTickets.guestTickets[0]?.guestStatus).toContain('16:00');
  });

  it('upserts a guest ticket cleanly without duplicating by ticketId', () => {
    const first = sampleGuestTicket();
    const updated: GuestTicketStatusView = { ...first, status: 'resolved', guestStatus: 'Heating restored.' };

    const s1 = clientReducer(initialClientState, { type: 'upsert-guest-ticket', ticket: first });
    const s2 = clientReducer(s1, { type: 'upsert-guest-ticket', ticket: updated });
    expect(s2.guestTickets).toHaveLength(1);
    expect(s2.guestTickets[0]?.status).toBe('resolved');
  });
});

describe('ticket workspace helpers, provenance honesty, and role gating', () => {
  it('maps P0-P3 urgency levels to distinct severity tones and classes', () => {
    expect(urgencyBadgeMeta('P0')).toMatchObject({ tone: 'critical', className: 'urgency-p0' });
    expect(urgencyBadgeMeta('P1')).toMatchObject({ tone: 'high', className: 'urgency-p1' });
    expect(urgencyBadgeMeta('P2')).toMatchObject({ tone: 'medium', className: 'urgency-p2' });
    expect(urgencyBadgeMeta('P3')).toMatchObject({ tone: 'low', className: 'urgency-p3' });
  });

  it('never labels deterministic fallback provenance as live LLM or OpenJev', () => {
    const fallback = formatProvenanceBadge({ engine: 'gemini-triage', live: false, note: 'Missing API key' });
    expect(fallback.live).toBe(false);
    expect(fallback.label).toMatch(/Deterministic Fallback/i);
    expect(fallback.label).not.toMatch(/Live/i);

    const missing = formatProvenanceBadge(undefined);
    expect(missing.live).toBe(false);
    expect(missing.label).toBe('Deterministic Fallback');

    const liveGemini = formatProvenanceBadge({ engine: 'gemini-triage', model: 'gemini-2.5-flash', live: true, latencyMs: 420 });
    expect(liveGemini.live).toBe(true);
    expect(liveGemini.label).toContain('Live Gemini');

    const liveOpenJev = formatProvenanceBadge({ engine: 'systemone-http', model: 'openjev-1', live: true });
    expect(liveOpenJev.live).toBe(true);
    expect(liveOpenJev.label).toContain('Live OpenJev');
  });

  it('formats Building Full vs Spare Room occupancy banners clearly', () => {
    const full: BuildingOccupancy = sampleCaseDraft().buildingOccupancy!;
    const fullBanner = formatBuildingOccupancyBanner(full);
    expect(fullBanner.tone).toBe('critical');
    expect(fullBanner.headline).toContain('Building Full (4/4 occupied)');
    expect(fullBanner.headline).toContain('No in-building relocation, escalated repair');

    const spare: BuildingOccupancy = {
      ...full,
      occupiedUnits: 3,
      freeSameBuildingUnits: ['unt-6afae923ccc8'],
      occupancyRate: 0.75,
      buildingFullNoRelocation: false,
      reason: 'Balcony 21 is available in the same building.'
    };
    const spareBanner = formatBuildingOccupancyBanner(spare);
    expect(spareBanner.tone).toBe('available');
    expect(spareBanner.headline).toContain('Spare room in building');
    expect(spareBanner.headline).toContain('Relocation proposed');
  });

  it('detects blocked Baby Tickets accurately even when historical blockedByIds are retained after unblock', () => {
    const ticket = sampleParentTicket();
    const openOwnerSub = ticket.subTickets[0]!;
    const blockedMaintSub = ticket.subTickets[1]!;

    expect(isSubTicketBlocked({ status: 'blocked', blockedByIds: [] })).toBe(true);
    expect(isSubTicketBlocked(blockedMaintSub, ticket)).toBe(true);
    expect(isSubTicketBlocked({ status: 'open', blockedByIds: [openOwnerSub.id] }, ticket)).toBe(true);
    expect(isSubTicketBlocked({ status: 'assigned', blockedByIds: [] })).toBe(false);

    // After owner approval resolves sub-1, sub-2 transitions to 'open' while retaining historical blockedByIds:
    const afterApprovalTicket: ParentTicket = {
      ...ticket,
      subTickets: [
        { ...openOwnerSub, status: 'resolved' },
        { ...blockedMaintSub, status: 'open' }
      ]
    };
    expect(isSubTicketBlocked(afterApprovalTicket.subTickets[1]!, afterApprovalTicket)).toBe(false);
    expect(isSubTicketBlocked({ status: 'open', blockedByIds: [openOwnerSub.id] })).toBe(false);

    // Cancelled blocker also unblocks downstream sub-ticket:
    const afterCancelledBlocker: ParentTicket = {
      ...ticket,
      subTickets: [
        { ...openOwnerSub, status: 'cancelled' },
        { ...blockedMaintSub, status: 'open' }
      ]
    };
    expect(isSubTicketBlocked(afterCancelledBlocker.subTickets[1]!, afterCancelledBlocker)).toBe(false);

    expect(formatOwnerShiftLabel('Sophie Wendt', 'on-call')).toBe('Sophie Wendt · on-call');
    expect(formatOwnerShiftLabel(undefined, 'unknown')).toBe('Unassigned');
  });

  it('disables Approve button on blocked sub-ticket actions and human-only actions', () => {
    expect(getActionApprovalState({ status: 'proposed', risk: 'needs-approval' }, false)).toMatchObject({
      allowed: true,
      label: 'Approve & Execute'
    });
    expect(getActionApprovalState({ status: 'proposed', risk: 'needs-approval' }, true)).toMatchObject({
      allowed: false,
      label: 'Blocked — await owner approval'
    });
    expect(getActionApprovalState({ status: 'proposed', risk: 'human-only' }, false)).toMatchObject({
      allowed: false,
      label: 'Manual human-only action'
    });
    expect(getActionApprovalState({ status: 'executed', risk: 'needs-approval' }, false).allowed).toBe(false);
  });

  it('maps DEFAULT_ARBIO_SCENARIOS S08 to Kanalblick 1.2 and S11 to Stadtbahn Studio', () => {
    const s08 = DEFAULT_ARBIO_SCENARIOS.find((s) => s.id === 'S08');
    const s11 = DEFAULT_ARBIO_SCENARIOS.find((s) => s.id === 'S11');
    expect(s08?.unitIds).toEqual(['unt-467bd4d4d64f']);
    expect(s11?.unitIds).toEqual(['unt-cab3955b7c25']);
  });

  it('enforces operator-only KB write-back approval requiring both passed and piiClean quality gates', () => {
    const cleanPending = sampleKbDraft();
    const piiBlocked = sampleKbDraft({
      qualityGate: {
        passed: false,
        piiClean: false,
        contradictionFree: true,
        confidence: 0.4,
        engine: 'deterministic-gate',
        notes: ['Email address detected']
      }
    });
    const nonPiiGateFailed = sampleKbDraft({
      qualityGate: {
        passed: false,
        piiClean: true,
        contradictionFree: false,
        confidence: 0.5,
        engine: 'deterministic-gate',
        notes: ['Contradicts existing house rule']
      }
    });
    const alreadyApproved = sampleKbDraft({ status: 'approved' });

    // Human support role (canApproveKb = false) may never approve or reject KB updates
    expect(canApproveKbDraft(false, cleanPending)).toBe(false);
    expect(canRejectKbDraft(false, cleanPending)).toBe(false);

    // Operator role (canApproveKb = true) requires BOTH passed && piiClean
    expect(canApproveKbDraft(true, cleanPending)).toBe(true);
    expect(canRejectKbDraft(true, cleanPending)).toBe(true);
    expect(canApproveKbDraft(true, piiBlocked)).toBe(false);
    expect(canApproveKbDraft(true, nonPiiGateFailed)).toBe(false);
    expect(canRejectKbDraft(true, piiBlocked)).toBe(true);
    expect(canRejectKbDraft(true, nonPiiGateFailed)).toBe(true);
    expect(canApproveKbDraft(true, alreadyApproved)).toBe(false);
  });
});

describe('guest privacy projection, photo guard, unit catalog & staff API headers', () => {
  it('strips aiObservation from guest photos and non-guestVisible events from guest timeline', () => {
    const safePhotos = projectGuestSafePhotos(sampleCaseDraft().photos);
    expect(safePhotos).toEqual([{ id: 'photo-1', caption: 'Vaillant boiler display showing F.28' }]);
    expect(Object.prototype.hasOwnProperty.call(safePhotos[0], 'aiObservation')).toBe(false);

    const filtered = filterGuestVisibleEvents([
      { at: ISO_NOW, actor: 'arbio-station', kind: 'guest-update', text: 'Visible update', guestVisible: true },
      { at: ISO_NOW, actor: 'staff:anna', kind: 'note', text: 'Owner threshold 300 EUR', guestVisible: false }
    ]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.text).toBe('Visible update');
    expect(formatGuestTicketStatus('in-progress')).toBe('In progress');
  });

  it('enforces client-side <= 1 MB and JPEG/PNG/WebP photo guard matching server limit', () => {
    expect(validateCasePhotoFile({ name: 'boiler.jpg', type: 'image/jpeg', size: 250_000 })).toBeNull();
    expect(validateCasePhotoFile({ name: 'boiler.webp', type: 'image/webp', size: MAX_CASE_PHOTO_BYTES })).toBeNull();
    expect(validateCasePhotoFile({ name: 'huge.png', type: 'image/png', size: MAX_CASE_PHOTO_BYTES + 1 })).toMatch(/1 MB/i);
    expect(validateCasePhotoFile({ name: 'manual.pdf', type: 'application/pdf', size: 10_000 })).toMatch(/JPEG, PNG, or WebP/i);
  });

  it('forwards replaceFacts: true through updateCaseDraft for clean guest fact deletion', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', async (_input: unknown, init?: RequestInit) => {
      bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
      return new Response(JSON.stringify({ draft: { ...sampleCaseDraft(), facts: [] } }), { status: 200 });
    });

    const updated = await updateCaseDraft('sess-lindenhof-1', 'dummy-guest-token-123456', {
      summary: 'Updated summary',
      facts: [],
      replaceFacts: true
    });
    expect(updated.draft.facts).toEqual([]);
    expect(bodies[0]).toEqual({
      summary: 'Updated summary',
      facts: [],
      replaceFacts: true
    });
  });

  it('prioritizes the 4 featured Lindenhof units and deduplicates unit catalog entries', () => {
    const { featured, others } = partitionUnitCatalog([
      ...DEFAULT_UNIT_OPTIONS,
      DEFAULT_UNIT_OPTIONS[0]!
    ]);
    expect(featured.map((u) => u.unitId)).toEqual([
      'unt-a80ad179fd0b',
      'unt-04d1cfc2733a',
      'unt-6afae923ccc8',
      'unt-f781c5368a2e'
    ]);
    expect(others.map((u) => u.unitId)).toEqual(['kastanienhof-3b']);
  });

  it('sends X-Session-Id alongside Authorization on staff ticket routes and supports unitId on createSession', async () => {
    const calls: { url: string; headers: Headers; body?: unknown }[] = [];
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, headers: init?.headers as Headers, body: init?.body });
      if (url === '/api/tickets') {
        return new Response(JSON.stringify({ tickets: [sampleParentTicket()], kbDrafts: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          session: {
            id: 'sess-new',
            unitId: 'unt-a80ad179fd0b',
            reservationId: 'res-loft31',
            createdAt: ISO_NOW,
            status: 'active',
            mode: 'ai',
            modeEpoch: 0,
            version: 0,
            language: 'en',
            humanLanguage: 'de',
            transport: 'local',
            participants: [],
            transcript: [],
            cards: [],
            gaps: [],
            providers: [],
            demo: true
          },
          tokens: {
            guest: 'dummy-guest-token-123456',
            human: 'dummy-human-token-123456',
            operator: 'dummy-operator-token-123456'
          },
          links: {
            guest: 'http://127.0.0.1:5173/?session=sess-new&role=guest#token=dummy-guest-token-123456',
            human: 'http://127.0.0.1:5173/?session=sess-new&role=human#token=dummy-human-token-123456',
            operator: 'http://127.0.0.1:5173/?session=sess-new&role=operator#token=dummy-operator-token-123456'
          }
        }),
        { status: 201 }
      );
    });

    const list = await fetchTickets('sess-staff-1', 'dummy-operator-token-123456');
    expect(list.tickets).toHaveLength(1);
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer dummy-operator-token-123456');
    expect(calls[0]?.headers.get('x-session-id')).toBe('sess-staff-1');

    const created = await createSession({
      language: 'en',
      humanLanguage: 'de',
      transport: 'local',
      unitId: 'unt-a80ad179fd0b',
      reservationId: 'res-loft31'
    });
    expect(created.session.unitId).toBe('unt-a80ad179fd0b');
    expect(created.session.reservationId).toBe('res-loft31');
    expect(calls[1]?.body).toBe(
      JSON.stringify({
        language: 'en',
        humanLanguage: 'de',
        transport: 'local',
        unitId: 'unt-a80ad179fd0b',
        reservationId: 'res-loft31'
      })
    );
  });
});

function sampleTraceStep(overrides: Partial<ExecutionTraceStep> = {}): ExecutionTraceStep {
  return {
    id: 'trace-1',
    sessionId: 'sess-lindenhof-1',
    stage: 'voice-tool',
    nodeName: 'get_unit_context',
    status: 'ok',
    startedAt: '2026-11-28T15:00:01.000Z',
    completedAt: '2026-11-28T15:00:01.142Z',
    durationMs: 142,
    summary: 'Loaded Lindenhof Loft 31 occupancy & house guide',
    provider: 'arbio-ops',
    model: 'local-4-layer',
    live: false,
    input: { unitId: 'unt-a80ad179fd0b', query: 'boiler F.28' },
    output: { buildingFullNoRelocation: true, conflictCount: 1 },
    metadata: { unitId: 'unt-a80ad179fd0b', buildingFull: true },
    ...overrides
  };
}

describe('n8n-style live execution trace protocol, reducer & canvas helpers', () => {
  it('parses trace server events, trace list responses, and fetches GET /api/sessions/:id/trace', async () => {
    const step = sampleTraceStep();
    const parsedEvent = parseServerEvent({ type: 'trace', step });
    expect(parsedEvent.type).toBe('trace');
    if (parsedEvent.type === 'trace') {
      expect(parsedEvent.step.id).toBe('trace-1');
      expect(parsedEvent.step.stage).toBe('voice-tool');
      expect(parsedEvent.step.durationMs).toBe(142);
    }

    const decoded = decodeServerEventFrame(JSON.stringify({ type: 'trace', step }));
    expect(decoded?.type).toBe('trace');
    expect(
      decodeServerEventFrame(JSON.stringify({ type: 'trace', step: { ...step, stage: 'unknown-stage' } }))
    ).toBeNull();

    const list = parseTraceListResponse({ steps: [step] });
    expect(list.steps).toHaveLength(1);
    expect(list.steps[0]?.nodeName).toBe('get_unit_context');

    const calls: { url: string; auth: string | null }[] = [];
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const headers = init?.headers as Headers;
      calls.push({ url: String(input), auth: headers.get('authorization') });
      return new Response(JSON.stringify({ steps: [step] }), { status: 200 });
    });

    const fetched = await fetchSessionTrace('sess-lindenhof-1', 'dummy-operator-token-123456');
    expect(fetched.steps).toHaveLength(1);
    expect(calls[0]).toEqual({
      url: '/api/sessions/sess-lindenhof-1/trace',
      auth: 'Bearer dummy-operator-token-123456'
    });
  });

  it('upserts trace-step in place (running -> ok) without duplication, handles replace/clear, and caps at 250 steps', () => {
    const runningStep = sampleTraceStep({
      id: 'tool-call-42',
      status: 'running',
      completedAt: undefined,
      durationMs: undefined,
      output: undefined,
      summary: 'Executing get_unit_context...'
    });
    const completedStep = sampleTraceStep({
      id: 'tool-call-42',
      status: 'ok',
      completedAt: '2026-11-28T15:00:01.310Z',
      durationMs: 310,
      output: { ok: true, freeSameBuildingUnits: [] },
      summary: 'Loaded unit context (building full)'
    });

    const s1 = reduceServerEvent(initialClientState, { type: 'trace', step: runningStep });
    expect(s1.traceSteps).toHaveLength(1);
    expect(s1.traceSteps[0]?.status).toBe('running');

    const s2 = clientReducer(s1, { type: 'trace-step', step: completedStep });
    expect(s2.traceSteps).toHaveLength(1);
    expect(s2.traceSteps[0]?.status).toBe('ok');
    expect(s2.traceSteps[0]?.durationMs).toBe(310);
    expect(s2.traceSteps[0]?.output).toEqual({ ok: true, freeSameBuildingUnits: [] });

    // Cap at 250 chronological steps, keeping the latest 250
    let cappedState = initialClientState;
    const baseMs = Date.parse('2026-11-28T15:00:00.000Z');
    for (let i = 0; i < 265; i += 1) {
      cappedState = clientReducer(cappedState, {
        type: 'trace-step',
        step: sampleTraceStep({
          id: `step-${i}`,
          startedAt: new Date(baseMs + i * 1000).toISOString(),
          summary: `Step #${i}`
        })
      });
    }
    expect(cappedState.traceSteps).toHaveLength(250);
    expect(cappedState.traceSteps[0]?.id).toBe('step-15');
    expect(cappedState.traceSteps[249]?.id).toBe('step-264');

    // trace-replace sorts chronologically & deduplicates, trace-clear empties
    const replaced = clientReducer(cappedState, {
      type: 'trace-replace',
      steps: [
        sampleTraceStep({ id: 'b', startedAt: '2026-11-28T15:00:05.000Z' }),
        sampleTraceStep({ id: 'a', startedAt: '2026-11-28T15:00:02.000Z' }),
        sampleTraceStep({ id: 'b', startedAt: '2026-11-28T15:00:05.000Z', status: 'warning' })
      ]
    });
    expect(replaced.traceSteps.map((s) => s.id)).toEqual(['a', 'b']);
    expect(replaced.traceSteps[1]?.status).toBe('warning');

    const cleared = clientReducer(replaced, { type: 'trace-clear' });
    expect(cleared.traceSteps).toEqual([]);
  });

  it('aggregates counts, latest status, latest latency, and live provenance accurately across all 8 stages', () => {
    const steps: ExecutionTraceStep[] = [
      sampleTraceStep({
        id: 'sp-1',
        stage: 'speech',
        nodeName: 'guest-stt',
        status: 'ok',
        startedAt: '2026-11-28T15:00:00.000Z',
        durationMs: 85,
        summary: 'Guest: Boiler shows F.28',
        live: true
      }),
      sampleTraceStep({
        id: 'vt-1',
        stage: 'voice-tool',
        nodeName: 'get_unit_context',
        status: 'ok',
        startedAt: '2026-11-28T15:00:01.000Z',
        durationMs: 42,
        summary: 'Fetched unit context',
        live: false
      }),
      sampleTraceStep({
        id: 'vt-2',
        stage: 'voice-tool',
        nodeName: 'capture_case_update',
        status: 'running',
        startedAt: '2026-11-28T15:00:02.000Z',
        durationMs: undefined,
        summary: 'Updating case draft...',
        live: false
      }),
      sampleTraceStep({
        id: 'sup-1',
        stage: 'supervisor',
        nodeName: 'supervisor-gate',
        status: 'ok',
        startedAt: '2026-11-28T15:00:03.000Z',
        durationMs: 410,
        summary: 'Currency gate passed',
        live: true
      }),
      sampleTraceStep({
        id: 'ctx-1',
        stage: 'context-enrich',
        nodeName: '4-layer-ops',
        status: 'warning',
        startedAt: '2026-11-28T15:00:04.000Z',
        durationMs: 18,
        summary: 'Building full (4/4) + keybox conflict',
        live: false
      }),
      sampleTraceStep({
        id: 's1-old',
        stage: 'system-one',
        nodeName: 'system1-parallel',
        status: 'ok',
        startedAt: '2026-11-28T15:00:05.000Z',
        durationMs: 910,
        summary: 'Initial System-1 pass',
        live: true
      }),
      sampleTraceStep({
        id: 's1-new',
        stage: 'system-one',
        nodeName: 'system1-fallback',
        status: 'ok',
        startedAt: '2026-11-28T15:00:06.000Z',
        durationMs: 24,
        summary: 'Local deterministic fallback used',
        live: false
      }),
      sampleTraceStep({
        id: 'pf-1',
        stage: 'policy-firewall',
        nodeName: 'policy-clamps',
        status: 'blocked',
        startedAt: '2026-11-28T15:00:07.000Z',
        durationMs: 7,
        summary: 'Owner > 300 EUR approval block applied',
        live: false
      }),
      sampleTraceStep({
        id: 'ti-1',
        stage: 'ticket-intake',
        nodeName: 'create-parent-ticket',
        status: 'error',
        startedAt: '2026-11-28T15:00:08.000Z',
        durationMs: 120,
        summary: 'Transient intake retry',
        live: false
      }),
      sampleTraceStep({
        id: 'ti-2',
        stage: 'ticket-intake',
        nodeName: 'create-parent-ticket',
        status: 'ok',
        startedAt: '2026-11-28T15:00:09.000Z',
        durationMs: 65,
        summary: 'Created tkt-1001 + 2 baby tickets',
        live: false
      })
    ];

    const nodes = summarizeStageNodes(steps);
    expect(nodes.map((n) => n.stage)).toEqual([...STAGE_ORDER]);
    expect(nodes).toHaveLength(8);

    const byStage = new Map(nodes.map((n) => [n.stage, n]));
    expect(byStage.get('speech')).toMatchObject({ count: 1, status: 'ok', latestDurationMs: 85, live: true });
    expect(byStage.get('voice-tool')).toMatchObject({ count: 2, runningCount: 1, status: 'running', live: false });
    expect(byStage.get('supervisor')).toMatchObject({ count: 1, status: 'ok', latestDurationMs: 410, live: true });
    expect(byStage.get('context-enrich')).toMatchObject({ count: 1, status: 'warning', latestDurationMs: 18, live: false });
    // Latest system-one run was deterministic fallback (live: false), never falsely labeled live: true
    expect(byStage.get('system-one')).toMatchObject({ count: 2, status: 'ok', latestDurationMs: 24, live: false });
    expect(byStage.get('policy-firewall')).toMatchObject({ count: 1, status: 'blocked', latestDurationMs: 7 });
    expect(byStage.get('ticket-intake')).toMatchObject({ count: 2, status: 'ok', latestDurationMs: 65 });
    expect(byStage.get('human-action')).toMatchObject({ count: 0, status: 'idle', latestStep: null, latestSummary: '' });
  });

  it('formats durations and safe JSON previews without throwing on circular references or truncation', () => {
    expect(formatDurationMs(undefined)).toBe('—');
    expect(formatDurationMs(0.4)).toBe('<1 ms');
    expect(formatDurationMs(812)).toBe('812 ms');
    expect(formatDurationMs(1420)).toBe('1.42 s');
    expect(formatDurationMs(12500)).toBe('12.5 s');

    expect(safeJsonPreview(undefined)).toBe('—');
    const circular: Record<string, unknown> = { ok: true, count: 42n };
    circular.self = circular;
    const preview = safeJsonPreview(circular);
    expect(preview).toContain('"count": "42"');
    expect(preview).toContain('[Circular]');

    const truncated = safeJsonPreview({ blob: 'x'.repeat(200) }, 60);
    expect(truncated).toContain('… (truncated)');
  });
});
