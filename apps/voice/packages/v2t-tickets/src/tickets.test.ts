import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  guestTicketStatusViewSchema,
  type BuildingOccupancy,
  type CaseIntakePayload,
  type ConflictWarning,
  type GuestCase,
  type SubTicketDraft
} from '@arbio-station/voice-contracts';
import {
  InvalidActionStateError,
  KbQualityGateError,
  STORE_FILE_NAME,
  SubTicketBlockedError,
  TicketService,
  TicketStore,
  TicketStoreError,
  buildAutoKbProposalFromTicket,
  draftKbUpdateFromTicket,
  evaluateKbQualityDeterministic,
  findCorrelatedTicket,
  replayNextSituationEvent,
  type SituationTimelineEntry
} from './index.js';
import { sanitizeAutoDraftText } from './kb-loop.js';

interface SituationFixture {
  id: string;
  title: string;
  whatCanStillHappen: SituationTimelineEntry[];
}

const SITUATIONS_PATH = resolve(import.meta.dirname, '../../../fixtures/arbio_data/situations.json');
const SITUATIONS: SituationFixture[] = JSON.parse(readFileSync(SITUATIONS_PATH, 'utf8'));

function getSituation(id: string): SituationFixture {
  const found = SITUATIONS.find((s) => s.id === id);
  if (!found) throw new Error(`Fixture situation ${id} not found`);
  return found;
}

const BASE_TIME = '2026-11-28T09:15:00.000Z';

function makeBuildingOccupancy(overrides: Partial<BuildingOccupancy> = {}): BuildingOccupancy {
  return {
    buildingId: 'bld-lindenhof-front',
    propertyId: 'prp-lindenhof',
    buildingName: 'Lindenhof Front Building',
    city: 'Berlin',
    totalUnits: 4,
    occupiedUnits: 4,
    freeSameBuildingUnits: [],
    freeSameCityUnits: ['unt-kanalblick-12'],
    occupancyRate: 1,
    buildingFullNoRelocation: true,
    evaluatedAt: BASE_TIME,
    windowFrom: '2026-11-28',
    windowTo: '2026-12-01',
    reason: 'All 4 units in Lindenhof Front Building are occupied tonight.',
    ...overrides
  };
}

function makeGuestCase(overrides: Partial<GuestCase> = {}): GuestCase {
  return {
    id: 'cas_s01_loft31',
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    channel: 'voice',
    reporter: 'guest',
    language: 'en',
    unitId: 'unt-a80ad179fd0b',
    reservationId: 'rsv-3eeb36b503f1',
    ownerId: 'own-lindenhof',
    city: 'Berlin',
    sessionId: 'ses_demo_s01',
    summary:
      'Gas boiler F.28 error in Lindenhof Loft 31; 15°C indoor temp with 2-year-old child. Owner threshold is 250 EUR (Frau Weiß, weiss@lindenhof.example).',
    category: 'heating-hot-water',
    subcategory: 'boiler-f28',
    scope: 'unit',
    urgency: {
      level: 'P1',
      baseLevel: 'P1',
      modifiers: ['cold-season', 'vulnerable-guest', 'building-full-no-relocation'],
      reason: 'No heating/hot water in winter with toddler and zero spare units in building.'
    },
    guestImpact: 'cannot-use',
    sentiment: 'distressed',
    resolvability: 'external-vendor',
    facts: [
      { key: 'errorCode', value: 'F.28', source: 'guest-said' },
      { key: 'temperature', value: '15C', source: 'guest-said' }
    ],
    attemptedSteps: ['Boiler reset button pressed once; F.28 returned after 20 minutes.'],
    photos: [],
    openQuestions: [],
    proposedActions: [
      {
        id: 'act_msg_guest_1',
        type: 'message-guest',
        team: 'guest-support',
        risk: 'needs-approval',
        status: 'proposed',
        label: 'Update guest on heating dispatch timeline',
        draft: 'We are coordinating an emergency heating technician and will confirm the visit window shortly.'
      }
    ],
    status: 'escalated',
    ticketIds: [],
    ...overrides
  };
}

function makeS01SubTicketDrafts(): SubTicketDraft[] {
  return [
    {
      key: 'owner-relations',
      team: 'owner-relations',
      title: 'Obtain owner approval above 250 EUR repair threshold',
      summary: 'Haustechnik Kowalczyk weekend surcharge + possible boiler replacement exceeds Frau Weiß 250 EUR threshold.',
      suggestedOwner: 'staff:katharina',
      ownerShiftStatus: 'on-duty',
      urgency: 'P1',
      blockedByKeys: [],
      requiredBeforeExecution: true,
      proposedActions: [
        {
          id: 'act_owner_approve_1',
          type: 'inform-owner',
          team: 'owner-relations',
          risk: 'needs-approval',
          status: 'proposed',
          label: 'Request urgent weekend repair approval from owner',
          draft: 'Boiler F.28 at Loft 31 requires urgent weekend technician visit exceeding 250 EUR threshold.'
        }
      ],
      evidenceRefs: ['eml-boiler-quote-4380']
    },
    {
      key: 'maintenance',
      team: 'maintenance',
      title: 'Dispatch heating technician to Loft 31',
      summary: 'Dispatch Haustechnik Kowalczyk once owner threshold approval is cleared.',
      suggestedOwner: 'staff:sophie',
      ownerShiftStatus: 'on-duty',
      urgency: 'P1',
      blockedByKeys: ['owner-relations'],
      requiredBeforeExecution: false,
      proposedActions: [
        {
          id: 'act_maint_dispatch_1',
          type: 'dispatch-maintenance',
          team: 'maintenance',
          risk: 'needs-approval',
          status: 'proposed',
          label: 'Confirm Haustechnik Kowalczyk 16:00 visit',
          draft: 'Dispatch technician to Lindenhof Loft 31 for recurring Vaillant F.28 fault.'
        }
      ],
      evidenceRefs: ['tkt-hist-boiler-f28']
    },
    {
      key: 'guest-support',
      team: 'guest-support',
      title: 'Keep family informed & prepare warmth / relocation fallback',
      summary: 'Confirm portable heater sufficiency and check alternative Berlin apartment if boiler cannot be fixed today.',
      suggestedOwner: 'staff:lena',
      ownerShiftStatus: 'on-duty',
      urgency: 'P1',
      blockedByKeys: [],
      requiredBeforeExecution: false,
      proposedActions: [
        {
          id: 'act_relocate_1',
          type: 'relocate-guest',
          team: 'guest-support',
          risk: 'needs-approval',
          status: 'proposed',
          label: 'Offer alternative Berlin apartment or hotel if boiler fix slips',
          draft: 'If the heating cannot be restored today, we will move your family to a warm apartment tonight.'
        }
      ],
      evidenceRefs: ['rsv-3eeb36b503f1']
    }
  ];
}

function makeIntakePayload(overrides: Partial<CaseIntakePayload> = {}): CaseIntakePayload {
  return {
    idempotencyKey: 'idem_s01_initial',
    case: makeGuestCase(),
    subTicketDrafts: makeS01SubTicketDrafts(),
    buildingOccupancy: makeBuildingOccupancy(),
    conflictWarnings: [
      {
        id: 'cnf_router_1',
        topic: 'appliance',
        field: 'boiler_status',
        winnerSource: 'guest-said',
        winnerValue: 'F.28 recurring fault after reset',
        supersededSource: 'auto-reply',
        supersededValue: 'simple reset resolves F.28 permanently',
        severity: 'warning',
        summary: 'Automated reset reply is superseded by recurring F.28 ignition fault.'
      }
    ],
    needsHumanTriage: false,
    triageProvenance: {
      engine: 'deterministic-triage-v1',
      live: false,
      note: 'Deterministic test fixture'
    },
    situationId: 'S01',
    ...overrides
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('packages/v2t-tickets — Agentic Parent Ticket + Baby Tickets Core', () => {
  it('handles idempotent ingestCase without creating duplicates', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const payload = makeIntakePayload();

    const first = service.ingestCase(payload);
    const second = service.ingestCase(payload);

    expect(first.created).toBe(true);
    expect(first.deduplicated).toBe(false);
    expect(first.ticket.team).toBe('guest-support');
    expect(first.ticket.dueBy).toBe('2026-11-28T10:15:00.000Z'); // P1 = +60m

    expect(second.created).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.ticket.id).toBe(first.ticket.id);
    expect(second.ticket.timeline).toHaveLength(first.ticket.timeline.length);
    expect(second.ticket.subTickets).toHaveLength(3);
    expect(service.listTickets()).toHaveLength(1);
    expect(service.listCases()).toHaveLength(1);
  });

  it('blocks maintenance Baby Ticket on owner-relations and auto-unblocks it when inform-owner action is approved', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const { ticket } = service.ingestCase(makeIntakePayload());

    const ownerSub = ticket.subTickets.find((s) => s.team === 'owner-relations')!;
    const maintSub = ticket.subTickets.find((s) => s.team === 'maintenance')!;
    const guestSub = ticket.subTickets.find((s) => s.team === 'guest-support')!;

    expect(ownerSub.status).toBe('open');
    expect(guestSub.status).toBe('open');
    expect(maintSub.status).toBe('blocked');
    expect(maintSub.blockedByIds).toEqual([ownerSub.id]);
    expect(maintSub.waitingOn).toBe('owner');

    // Guard: cannot move blocked maintenance ticket to in-progress without forceUnblock
    expect(() =>
      service.updateSubTicket(ticket.id, maintSub.id, {
        status: 'in-progress',
        actor: 'staff:sophie'
      })
    ).toThrow(SubTicketBlockedError);

    // One-click approve inform-owner on owner-relations Baby Ticket -> auto-unblocks maintenance!
    const approval = service.approveAction(ticket.id, 'act_owner_approve_1', {
      actor: 'staff:katharina'
    });

    expect(approval.action.status).toBe('executed');
    expect(approval.action.approvedBy).toBe('staff:katharina');
    expect(approval.live).toBe(false);
    expect(approval.unblockedSubTicketIds).toEqual([maintSub.id]);

    const updatedOwner = approval.ticket.subTickets.find((s) => s.id === ownerSub.id)!;
    const updatedMaint = approval.ticket.subTickets.find((s) => s.id === maintSub.id)!;

    expect(updatedOwner.status).toBe('resolved');
    expect(updatedMaint.status).toBe('open');
    expect(updatedMaint.waitingOn).toBeUndefined();
    expect(
      approval.ticket.timeline.some(
        (e) => !e.guestVisible && e.text.includes('Auto-unblocked') && e.text.includes(maintSub.id)
      )
    ).toBe(true);

    // Now maintenance can progress to in-progress and resolved; when all Baby Tickets complete,
    // an internal suggestion note is logged for Guest Comm.
    service.updateSubTicket(ticket.id, maintSub.id, {
      status: 'in-progress',
      actor: 'staff:sophie',
      note: 'Technician dispatched on site.'
    });
    service.updateSubTicket(ticket.id, maintSub.id, {
      status: 'resolved',
      actor: 'staff:sophie'
    });
    const finalSubUpdate = service.updateSubTicket(ticket.id, guestSub.id, {
      status: 'resolved',
      actor: 'staff:lena'
    });

    expect(finalSubUpdate.allSubTicketsComplete).toBe(true);
    expect(
      finalSubUpdate.ticket.timeline.some(
        (e) =>
          !e.guestVisible &&
          e.text.includes('All specialist sub-tickets are resolved or cancelled')
      )
    ).toBe(true);
  });

  it('correlates same-unit follow-up into existing ticket and widens different-unit same-building into building scope with building-management Baby Ticket', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const first = service.ingestCase(makeIntakePayload());
    expect(first.ticket.scope).toBe('unit');

    // 1. Follow-up call on the SAME unit & category -> update-unit (no duplicate ticket)
    const callbackCase = makeGuestCase({
      id: 'cas_s01_callback',
      summary: 'Guest called back: portable heater is not enough for the bedroom.'
    });
    const callbackRes = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_s01_callback',
        case: callbackCase,
        subTicketDrafts: []
      })
    );

    expect(callbackRes.created).toBe(false);
    expect(callbackRes.correlated).toBe(true);
    expect(callbackRes.correlationAction).toBe('update-unit');
    expect(callbackRes.ticket.id).toBe(first.ticket.id);
    expect(callbackRes.ticket.caseIds).toEqual(['cas_s01_loft31', 'cas_s01_callback']);
    expect(callbackRes.ticket.scope).toBe('unit');
    expect(service.listTickets()).toHaveLength(1);

    // 2. Second case on DIFFERENT unit (Balcony 21) in the SAME building -> widen-to-building!
    const balcony21Case = makeGuestCase({
      id: 'cas_s04_balcony21',
      unitId: 'unt-6afae923ccc8',
      reservationId: 'rsv-03585cf0370c',
      summary: 'Cold shower and cold radiators in Lindenhof Balcony 21.'
    });
    const buildingRes = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_s04_balcony21',
        case: balcony21Case,
        subTicketDrafts: [],
        buildingOccupancy: makeBuildingOccupancy()
      })
    );

    expect(buildingRes.created).toBe(false);
    expect(buildingRes.correlated).toBe(true);
    expect(buildingRes.correlationAction).toBe('widen-to-building');
    expect(buildingRes.ticket.id).toBe(first.ticket.id);
    expect(buildingRes.ticket.scope).toBe('building');
    expect(buildingRes.ticket.caseIds).toContain('cas_s04_balcony21');
    expect(
      buildingRes.ticket.timeline.some(
        (e) => e.kind === 'scope-changed' && !e.guestVisible && e.text.includes('building')
      )
    ).toBe(true);
    const bldgMgmtSub = buildingRes.ticket.subTickets.find(
      (s) => s.team === 'building-management'
    );
    expect(bldgMgmtSub).toBeDefined();
    expect(bldgMgmtSub?.proposedActions[0]?.type).toBe('escalate-building-mgmt');
    expect(service.listTickets()).toHaveLength(1);

    // 3. Same city + internet-tv across 2 different buildings -> widen-to-supplier!
    const wifiUnit1 = makeGuestCase({
      id: 'cas_wifi_1',
      unitId: 'unt-467bd4d4d64f',
      category: 'internet-tv',
      city: 'Berlin',
      summary: 'Fiber internet down at Kanalblick 1.2.',
      proposedActions: []
    });
    const wifiTicket1 = service.ingestCase({
      idempotencyKey: 'idem_wifi_1',
      case: wifiUnit1,
      subTicketDrafts: [],
      conflictWarnings: [],
      needsHumanTriage: false
    });

    const wifiUnit2 = makeGuestCase({
      id: 'cas_wifi_2',
      unitId: 'unt-other-berlin-99',
      category: 'internet-tv',
      city: 'Berlin',
      summary: 'Internet outage at second Berlin property.',
      proposedActions: []
    });
    const wifiTicket2 = service.ingestCase({
      idempotencyKey: 'idem_wifi_2',
      case: wifiUnit2,
      subTicketDrafts: [],
      conflictWarnings: [],
      needsHumanTriage: false
    });

    expect(wifiTicket2.correlated).toBe(true);
    expect(wifiTicket2.correlationAction).toBe('widen-to-supplier');
    expect(wifiTicket2.ticket.id).toBe(wifiTicket1.ticket.id);
    expect(wifiTicket2.ticket.scope).toBe('supplier');
    expect(wifiTicket2.ticket.subTickets.some((s) => s.team === 'vendor')).toBe(true);

    // Direct correlator sanity check: closed tickets are ignored
    const closedClone = { ...first.ticket, status: 'closed' as const };
    expect(findCorrelatedTicket([closedClone], callbackCase, 'bld-lindenhof-front')).toBeNull();
  });

  it('supports one-click approveAction with editedDraft, rejects double-execution, and updates guest-visible status', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const { ticket } = service.ingestCase(makeIntakePayload());

    const editedMessage =
      'Hi Anna, our heating technician is confirmed for 16:00 today and we are delivering a second space heater now.';

    const approved = service.approveAction(ticket.id, 'act_msg_guest_1', {
      actor: 'staff:lena',
      editedDraft: editedMessage
    });

    expect(approved.action.status).toBe('executed');
    expect(approved.action.draft).toBe(editedMessage);
    expect(approved.ticket.guestStatus).toBe(editedMessage);

    const guestEvents = approved.ticket.timeline.filter((e) => e.guestVisible);
    expect(guestEvents.at(-1)?.kind).toBe('guest-update');
    expect(guestEvents.at(-1)?.text).toBe(editedMessage);

    // Re-approving an executed action throws InvalidActionStateError
    expect(() =>
      service.approveAction(ticket.id, 'act_msg_guest_1', { actor: 'staff:lena' })
    ).toThrow(InvalidActionStateError);

    // Rejecting another proposed action marks it rejected and blocks subsequent approval
    const rejected = service.rejectAction(ticket.id, 'act_maint_dispatch_1', {
      actor: 'staff:sophie',
      reason: 'Waiting for part availability confirmation'
    });
    expect(rejected.action.status).toBe('rejected');
    expect(() =>
      service.approveAction(ticket.id, 'act_maint_dispatch_1', { actor: 'staff:sophie' })
    ).toThrow(InvalidActionStateError);
  });

  it('strictly projects guest views without leaking internal events, Baby Tickets, conflict warnings, or cost quotes', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const { ticket } = service.ingestCase(makeIntakePayload());

    // Add an internal note containing sensitive staff-only details
    const ownerSub = ticket.subTickets.find((s) => s.team === 'owner-relations')!;
    service.updateSubTicket(ticket.id, ownerSub.id, {
      actor: 'staff:katharina',
      note: 'Frau Weiß email weiss@lindenhof.example, boiler quote 4,380 EUR, smart lock battery at 5%.'
    });

    const views = service.getGuestTicketViews({ reservationId: 'rsv-3eeb36b503f1' });
    expect(views).toHaveLength(1);

    const view = guestTicketStatusViewSchema.parse(views[0]);
    const serialized = JSON.stringify(view);

    // Structural guarantees
    expect('subTickets' in view).toBe(false);
    expect('conflictWarnings' in view).toBe(false);
    expect('buildingOccupancy' in view).toBe(false);
    expect('proposedActions' in view).toBe(false);
    expect(view.visibleEvents.length).toBeGreaterThanOrEqual(1);
    expect(view.visibleEvents.every((e) => e.guestVisible === true)).toBe(true);

    // Zero internal leakage
    expect(serialized).not.toContain('4,380');
    expect(serialized).not.toContain('250 EUR');
    expect(serialized).not.toContain('Frau Weiß');
    expect(serialized).not.toContain('weiss@lindenhof.example');
    expect(serialized).not.toContain('battery');
    expect(serialized).not.toContain('owner-relations');
    expect(serialized).not.toContain('superseded');
  });

  it('replays real S01, S02, S04, S07, and S11 situation events with accurate ticket mutations', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });

    // S01: Boiler quote / replacement / electrode failure -> urgent inform-owner + urgency escalation
    const s01Ticket = service.ingestCase(
      makeIntakePayload({
        case: makeGuestCase({
          urgency: {
            level: 'P2',
            baseLevel: 'P2',
            modifiers: ['cold-season'],
            reason: 'Initial heating trouble report'
          }
        }),
        subTicketDrafts: []
      })
    ).ticket;
    const s01Fixture = getSituation('S01');
    const s01ElectrodeEvent = s01Fixture.whatCanStillHappen[4]!; // ignition electrode broken, no safe temporary fix
    const replayedS01 = replayNextSituationEvent(s01Ticket, s01ElectrodeEvent);

    expect(replayedS01.ticket.replayedEventCount).toBe(1);
    expect(replayedS01.event.guestVisible).toBe(false);
    expect(replayedS01.ticket.urgency.level).toBe('P1'); // raised from P2 -> P1
    expect(
      replayedS01.ticket.subTickets.some(
        (s) =>
          s.team === 'owner-relations' &&
          s.proposedActions.some((a) => a.type === 'inform-owner')
      )
    ).toBe(true);

    // S01 explicit 4,380 EUR boiler replacement quote raises urgency again (P1 -> P0)
    const replayedBoilerQuote = replayNextSituationEvent(
      replayedS01.ticket,
      'Haustechnik Kowalczyk confirmed boiler replacement quote of 4,380 EUR is needed.',
      { at: '2026-11-28T17:00:00+01:00', actor: 'replay:Haustechnik Kowalczyk' }
    );
    expect(replayedBoilerQuote.ticket.replayedEventCount).toBe(2);
    expect(replayedBoilerQuote.ticket.urgency.level).toBe('P0');

    // S04: Studio 11 in same front building -> widens scope to 'building' & adds building-management Baby Ticket
    const s04Fixture = getSituation('S04');
    const s04Studio11Event = s04Fixture.whatCanStillHappen[4]!; // "A guest arrives in Studio 11, in the same front building."
    const replayedS04 = replayNextSituationEvent(s01Ticket, s04Studio11Event);
    expect(replayedS04.ticket.scope).toBe('building');
    expect(
      replayedS04.ticket.subTickets.some((s) => s.team === 'building-management')
    ).toBe(true);
    expect(replayedS04.ticket.timeline.some((e) => e.kind === 'scope-changed')).toBe(true);

    // S07: New Airbnb booking -> expires stale relocation action & proposes fresh relocation option
    const s07Base = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_s07_base',
        case: makeGuestCase({
          id: 'cas_s07',
          unitId: 'unt-a3bd2dc97b50',
          city: 'Vienna',
          category: 'booking',
          proposedActions: [
            {
              id: 'act_stale_reloc',
              type: 'relocate-guest',
              team: 'guest-support',
              risk: 'needs-approval',
              status: 'proposed',
              label: 'Move Arjun to Hofgarten Penthouse Top 12',
              draft: 'We can move you to Top 12 for the extension week.'
            }
          ]
        }),
        subTicketDrafts: []
      })
    ).ticket;
    const s07Fixture = getSituation('S07');
    const s07AirbnbEvent = s07Fixture.whatCanStillHappen[1]!; // New Airbnb booking for Hofgarten Penthouse (Top 12)
    const replayedS07 = replayNextSituationEvent(s07Base, s07AirbnbEvent);

    const staleAction = replayedS07.ticket.proposedActions.find((a) => a.id === 'act_stale_reloc')!;
    expect(staleAction.status).toBe('expired');
    const freshRelocActions = replayedS07.ticket.proposedActions.filter(
      (a) => a.type === 'relocate-guest' && a.status === 'proposed'
    );
    expect(freshRelocActions).toHaveLength(1);

    // S02: Smart lock battery critical 5% -> escalates urgency to P0 & adds property-management Baby Ticket
    const s02Fixture = getSituation('S02');
    const s02BatteryEvent = s02Fixture.whatCanStillHappen[0]!; // battery critical (5%)
    const replayedS02 = replayNextSituationEvent(s01Ticket, s02BatteryEvent);
    expect(replayedS02.ticket.urgency.level).toBe('P0');
    expect(
      replayedS02.ticket.subTickets.some((s) => s.team === 'property-management')
    ).toBe(true);

    // S11: Pest / owner Herr Lechner -> ensures owner-relations blocks maintenance + proposes block-calendar
    const s11Base = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_s11_base',
        case: makeGuestCase({
          id: 'cas_s11',
          unitId: 'unt-cab3955b7c25',
          city: 'Vienna',
          category: 'pests',
          proposedActions: []
        }),
        subTicketDrafts: [
          {
            key: 'maintenance',
            team: 'maintenance',
            title: 'Coordinate pest inspection',
            summary: 'Inspect mattress seam for bed bugs.',
            urgency: 'P1',
            blockedByKeys: [],
            requiredBeforeExecution: false,
            proposedActions: [],
            evidenceRefs: []
          }
        ]
      })
    ).ticket;
    const s11Fixture = getSituation('S11');
    const s11OwnerEvent = s11Fixture.whatCanStillHappen[3]!; // Herr Lechner says nobody enters the flat without him
    const replayedS11 = replayNextSituationEvent(s11Base, s11OwnerEvent);
    const ownerRelSub = replayedS11.ticket.subTickets.find((s) => s.team === 'owner-relations');
    const maintSub = replayedS11.ticket.subTickets.find((s) => s.team === 'maintenance');
    expect(ownerRelSub).toBeDefined();
    expect(maintSub?.status).toBe('blocked');
    expect(maintSub?.blockedByIds).toContain(ownerRelSub!.id);
    expect(
      replayedS11.ticket.proposedActions.some((a) => a.type === 'block-calendar')
    ).toBe(true);
  });

  it('enforces PII/secret/contradiction gates in kb-loop and requires explicit human approval before publishing', async () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const { ticket } = service.ingestCase(makeIntakePayload());

    // 1. Raw email -> piiClean: false, passed: false
    const emailDraft = await draftKbUpdateFromTicket(ticket, {
      title: 'Boiler escalation contact',
      proposedContent: 'Always email weiss@lindenhof.example whenever boiler F.28 triggers in Loft 31.'
    });
    expect(emailDraft.status).toBe('pending-approval');
    expect(emailDraft.qualityGate.piiClean).toBe(false);
    expect(emailDraft.qualityGate.passed).toBe(false);

    // 2. Phone number -> piiClean: false, passed: false
    const phoneDraft = await draftKbUpdateFromTicket(ticket, {
      title: 'Night phone escalation',
      proposedContent: 'Call the technician directly at +49 30 55581920 for weekend boiler failures.'
    });
    expect(phoneDraft.qualityGate.piiClean).toBe(false);
    expect(phoneDraft.qualityGate.passed).toBe(false);

    // 3. 4-8 digit access/PIN code -> piiClean: false, passed: false
    const pinDraft = await draftKbUpdateFromTicket(ticket, {
      title: 'Backup key box access',
      proposedContent: 'Open the backup key box in the bike room using door code 482910 when smart lock fails.'
    });
    expect(pinDraft.qualityGate.piiClean).toBe(false);
    expect(pinDraft.qualityGate.passed).toBe(false);

    // 4. EUR quote tied to personal name -> piiClean: false, passed: false
    const quoteDraft = await draftKbUpdateFromTicket(ticket, {
      title: 'Boiler replacement cost',
      proposedContent: 'Frau Weiß received a boiler replacement quote of 4,380 EUR from Haustechnik Kowalczyk.'
    });
    expect(quoteDraft.qualityGate.piiClean).toBe(false);
    expect(quoteDraft.qualityGate.passed).toBe(false);

    // 5. Vague/empty content -> passed: false
    const vagueDraft = await draftKbUpdateFromTicket(ticket, {
      title: 'Heating update',
      proposedContent: 'Fixed.'
    });
    expect(vagueDraft.qualityGate.passed).toBe(false);

    // 6. Contradiction with ticket.conflictWarnings -> contradictionFree: false, passed: false
    const contradictionDraft = await draftKbUpdateFromTicket(ticket, {
      title: 'Boiler reset guidance',
      proposedContent:
        'Advise guests that a simple reset resolves F.28 permanently without calling a technician.'
    });
    expect(contradictionDraft.qualityGate.contradictionFree).toBe(false);
    expect(contradictionDraft.qualityGate.passed).toBe(false);

    // 7. Injected async qualityChecker CANNOT bypass deterministic PII failure
    const bypassAttempt = await draftKbUpdateFromTicket(
      ticket,
      {
        title: 'Keybox backup',
        proposedContent: 'Use keypad PIN 7391 for the courtyard gate when battery dies.'
      },
      async () => ({
        passed: true,
        piiClean: true,
        contradictionFree: true,
        confidence: 0.99,
        engine: 'mock-system1-checker',
        notes: ['Looks fine to external model']
      })
    );
    expect(bypassAttempt.qualityGate.piiClean).toBe(false);
    expect(bypassAttempt.qualityGate.passed).toBe(false);

    // 8. Clean generalized operational knowledge via resolveTicket -> pending-approval until explicit approveKbDraft!
    const resolved = await service.resolveTicket(ticket.id, {
      actor: 'staff:lena',
      resolutionSummary: 'Boiler ignition electrode replaced and heating restored.',
      kbProposal: {
        title: 'Recurring boiler F.28 troubleshooting and escalation protocol',
        proposedContent:
          'When a gas boiler shows a recurring F.28 fault after one reset in winter, do not ask the guest to reset repeatedly. Check if the backup electric heater is sufficient for all bedrooms, verify building-wide heating status, and route to Maintenance plus Owner Relations if weekend dispatch exceeds the unit repair threshold.',
        targetLayer: 'building'
      }
    });

    expect(resolved.ticket.status).toBe('resolved');
    expect(resolved.kbDraft).toBeDefined();
    expect(resolved.kbDraft?.status).toBe('pending-approval');
    expect(resolved.kbDraft?.qualityGate.piiClean).toBe(true);
    expect(resolved.kbDraft?.qualityGate.contradictionFree).toBe(true);
    expect(resolved.kbDraft?.qualityGate.passed).toBe(true);

    // Explicitly approve clean KB draft
    const approvedDraft = service.approveKbDraft(resolved.kbDraft!.id, 'staff:katharina');
    expect(approvedDraft.status).toBe('approved');
    expect(approvedDraft.approvedBy).toBe('staff:katharina');
    expect(approvedDraft.decidedAt).toBeDefined();

    // Persisting a PII-dirty draft via createKbDraft must block approveKbDraft!
    const dirtyStored = await service.createKbDraft(ticket.id, {
      title: 'Direct contact note',
      proposedContent: 'Contact owner directly via weiss@lindenhof.example for approval.'
    });
    expect(dirtyStored.status).toBe('pending-approval');
    expect(() => service.approveKbDraft(dirtyStored.id, 'staff:katharina')).toThrow(
      KbQualityGateError
    );

    const rejectedDraft = service.rejectKbDraft(dirtyStored.id, 'staff:katharina', 'Contains owner email');
    expect(rejectedDraft.status).toBe('rejected');
  });

  it('persists atomically to tickets-store.json and survives full round-trip reload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arbio-tickets-test-'));
    tempDirs.push(dir);

    const service1 = new TicketService({ dataDir: dir, now: () => new Date(BASE_TIME) });
    const ingested = service1.ingestCase(makeIntakePayload());
    service1.approveAction(ingested.ticket.id, 'act_owner_approve_1', { actor: 'staff:katharina' });
    const resolved = await service1.resolveTicket(ingested.ticket.id, {
      actor: 'staff:lena',
      autoDraftKb: true,
      resolutionSummary: 'Verified hot water and heating restored across the apartment.'
    });

    // File must exist at <dataDir>/tickets-store.json
    const storeFile = join(dir, STORE_FILE_NAME);
    const rawDisk = JSON.parse(readFileSync(storeFile, 'utf8'));
    expect(rawDisk.version).toBe(1);
    expect(rawDisk.tickets).toHaveLength(1);
    expect(rawDisk.kbDrafts).toHaveLength(1);

    // Reload from disk in a brand-new TicketService instance
    const service2 = new TicketService({ dataDir: dir });
    const reloadedTicket = service2.getTicket(ingested.ticket.id);
    expect(reloadedTicket).toBeDefined();
    expect(reloadedTicket?.status).toBe('resolved');
    expect(
      reloadedTicket?.subTickets.find((s) => s.team === 'maintenance')?.status
    ).toBe('open');
    expect(service2.getCase('cas_s01_loft31')).toBeDefined();
    expect(service2.listKbDrafts('pending-approval')).toHaveLength(1);
    expect(service2.getKbDraft(resolved.kbDraft!.id)?.qualityGate.piiClean).toBe(true);

    // Idempotency survives reload!
    const replayIdem = service2.ingestCase(makeIntakePayload());
    expect(replayIdem.deduplicated).toBe(true);
    expect(replayIdem.ticket.id).toBe(ingested.ticket.id);

    // Corrupt store file fails validation cleanly on reload
    const corruptDir = mkdtempSync(join(tmpdir(), 'arbio-tickets-corrupt-'));
    tempDirs.push(corruptDir);
    writeFileSync(join(corruptDir, STORE_FILE_NAME), '{"version":1,"tickets":"broken"}', 'utf8');
    expect(() => new TicketStore({ dataDir: corruptDir })).toThrow(TicketStoreError);
  });

  it('supports forceUnblock override, direct blocker resolution auto-unblock, custom actionExecutor provenance, and store bounds', async () => {
    const service = new TicketService({
      now: () => new Date(BASE_TIME),
      storeOptions: { maxTickets: 2, maxEventsPerTicket: 5 }
    });

    const { ticket } = service.ingestCase(makeIntakePayload());
    const ownerSub = ticket.subTickets.find((s) => s.team === 'owner-relations')!;
    const maintSub = ticket.subTickets.find((s) => s.team === 'maintenance')!;

    // 1. forceUnblock: true allows explicit operator override on blocked Baby Ticket
    const forced = service.updateSubTicket(ticket.id, maintSub.id, {
      status: 'in-progress',
      actor: 'staff:sophie',
      forceUnblock: true
    });
    expect(forced.subTicket.status).toBe('in-progress');
    expect(forced.subTicket.waitingOn).toBeUndefined();

    // 2. Custom live actionExecutor sets live: true on relocate-guest and updates guestStatus
    const relocResult = service.approveAction(ticket.id, 'act_relocate_1', {
      actor: 'staff:lena',
      actionExecutor: () => ({
        executed: true,
        live: true,
        detail: 'Dispatched via live guest messaging channel'
      })
    });
    expect(relocResult.live).toBe(true);
    expect(relocResult.action.status).toBe('executed');
    expect(relocResult.ticket.guestStatus).toContain('warm apartment');

    // 3. Replaying a new boiler quote after owner-relations resolved reopens owner-relations
    service.updateSubTicket(ticket.id, ownerSub.id, { status: 'resolved', actor: 'staff:katharina' });
    const replayed = service.replaySituationEvent(
      ticket.id,
      'Technician sent a boiler replacement quote of 4,380 EUR.',
      { at: '2026-11-28T17:30:00.000Z', actor: 'replay:vendor' }
    );
    expect(
      replayed.ticket.subTickets.find((s) => s.team === 'owner-relations')?.status
    ).toBe('open');
    // Timeline bound preserved initial 'created' event while staying <= maxEventsPerTicket (5)
    expect(replayed.ticket.timeline.length).toBeLessThanOrEqual(5);
    expect(replayed.ticket.timeline[0]?.kind).toBe('created');

    // 4. Cleanliness in two different units in the SAME building must NOT falsely widen to building
    const clean1 = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_clean_1',
        case: makeGuestCase({
          id: 'cas_clean_1',
          unitId: 'unt-clean-a',
          category: 'cleanliness',
          summary: 'Missing towels in unit A.',
          proposedActions: []
        }),
        subTicketDrafts: [],
        buildingOccupancy: makeBuildingOccupancy()
      })
    );
    expect(clean1.created).toBe(true);
    expect(service.listTickets()).toHaveLength(2);

    // Resolving ticket 1 allows store to evict oldest resolved ticket when a 3rd ticket arrives at maxTickets=2
    await service.resolveTicket(ticket.id, { actor: 'staff:lena' });
    const clean2 = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_clean_2',
        case: makeGuestCase({
          id: 'cas_clean_2',
          unitId: 'unt-clean-b',
          category: 'cleanliness',
          summary: 'Unmade sofa bed in unit B.',
          proposedActions: []
        }),
        subTicketDrafts: [],
        buildingOccupancy: makeBuildingOccupancy()
      })
    );
    expect(clean2.created).toBe(true);
    expect(clean2.correlated).toBe(false);
    expect(service.listTickets()).toHaveLength(2);

    // 5. KB gate distinguishes legitimate 4-digit appliance model numbers from 4-digit door PINs
    const routerModelDraft = await draftKbUpdateFromTicket(clean2.ticket, {
      title: 'Router restart guidance for FRITZ!Box units',
      proposedContent:
        'For units equipped with a FRITZ!Box 7590 router in the hallway cupboard, power cycle the router for 60 seconds and confirm the DSL indicator stays solid.'
    });
    expect(routerModelDraft.qualityGate.piiClean).toBe(true);
    expect(routerModelDraft.qualityGate.passed).toBe(true);

    const fourDigitPinDraft = await draftKbUpdateFromTicket(clean2.ticket, {
      title: 'Emergency keypad entry',
      proposedContent:
        'If the guest smart lock stops responding, unlock the bike-room box with door code 7590.'
    });
    expect(fourDigitPinDraft.qualityGate.piiClean).toBe(false);
    expect(fourDigitPinDraft.qualityGate.passed).toBe(false);

    // 6. Direct updateSubTicket resolution of a blocker auto-unblocks sibling Baby Tickets
    const directSvc = new TicketService({ now: () => new Date(BASE_TIME) });
    const directIngested = directSvc.ingestCase(makeIntakePayload());
    const dOwner = directIngested.ticket.subTickets.find((s) => s.team === 'owner-relations')!;
    const dMaint = directIngested.ticket.subTickets.find((s) => s.team === 'maintenance')!;
    expect(dMaint.status).toBe('blocked');
    const directResolved = directSvc.updateSubTicket(directIngested.ticket.id, dOwner.id, {
      status: 'resolved',
      actor: 'staff:katharina'
    });
    expect(directResolved.unblockedSubTicketIds).toEqual([dMaint.id]);
    expect(
      directResolved.ticket.subTickets.find((s) => s.id === dMaint.id)?.status
    ).toBe('open');
  });

  it('blocks approveAction on a blocked maintenance Baby Ticket until owner-relations is approved, and rejects human-only actions', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const { ticket } = service.ingestCase(
      makeIntakePayload({
        case: makeGuestCase({
          proposedActions: [
            {
              id: 'act_refund_1',
              type: 'refund-review',
              team: 'finance',
              risk: 'human-only',
              status: 'proposed',
              label: 'Review 40% compensation request',
              draft: 'Guest requested 40% refund for cold apartment.'
            }
          ]
        })
      })
    );

    const ownerSub = ticket.subTickets.find((s) => s.team === 'owner-relations')!;
    const maintSub = ticket.subTickets.find((s) => s.team === 'maintenance')!;
    expect(maintSub.status).toBe('blocked');
    expect(maintSub.blockedByIds).toEqual([ownerSub.id]);

    // 1. Clicking Approve on blocked maintenance Baby Ticket MUST throw SubTicketBlockedError
    expect(() =>
      service.approveAction(ticket.id, 'act_maint_dispatch_1', {
        actor: 'staff:sophie'
      })
    ).toThrow(SubTicketBlockedError);

    // Even if explicitly passing subTicketId, blocked Baby Ticket cannot be bypassed
    expect(() =>
      service.approveAction(ticket.id, 'act_maint_dispatch_1', {
        actor: 'staff:sophie',
        subTicketId: maintSub.id
      })
    ).toThrow(SubTicketBlockedError);

    // Verify maintenance action remained 'proposed' (no partial mutation)
    expect(
      service
        .getTicket(ticket.id)
        ?.subTickets.find((s) => s.id === maintSub.id)
        ?.proposedActions.find((a) => a.id === 'act_maint_dispatch_1')?.status
    ).toBe('proposed');

    // 2. Approving owner-relations unblocks maintenance, after which maintenance action CAN be approved
    const ownerApproval = service.approveAction(ticket.id, 'act_owner_approve_1', {
      actor: 'staff:katharina'
    });
    expect(ownerApproval.unblockedSubTicketIds).toEqual([maintSub.id]);

    const maintApproval = service.approveAction(ticket.id, 'act_maint_dispatch_1', {
      actor: 'staff:sophie'
    });
    expect(maintApproval.action.status).toBe('executed');

    // 3. Approving a human-only (refund-review) action MUST throw InvalidActionStateError
    expect(() =>
      service.approveAction(ticket.id, 'act_refund_1', {
        actor: 'staff:lena'
      })
    ).toThrow(InvalidActionStateError);
    expect(() =>
      service.approveAction(ticket.id, 'act_refund_1', {
        actor: 'staff:lena'
      })
    ).toThrow(/human-only/i);

    // 4. Replayed refund/compensation event proposes refund-review with risk: 'human-only' and blocks 1-click approveAction
    const baseWithoutRefund = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_replay_refund',
        case: makeGuestCase({
          id: 'cas_replay_refund',
          unitId: 'unt-replay-refund-01',
          proposedActions: []
        }),
        subTicketDrafts: []
      })
    ).ticket;
    const replayed = service.replaySituationEvent(
      baseWithoutRefund.id,
      'Guest is demanding a 40% refund / money back of 148 EUR for the heating outage.',
      { at: '2026-11-28T18:00:00.000Z', actor: 'replay:guest' }
    );
    const replayedRefund = replayed.ticket.proposedActions.find((a) => a.type === 'refund-review');
    expect(replayedRefund).toBeDefined();
    expect(replayedRefund?.risk).toBe('human-only');
    expect(() =>
      service.approveAction(replayed.ticket.id, replayedRefund!.id, { actor: 'staff:lena' })
    ).toThrow(InvalidActionStateError);
  });

  it('enforces direct intake policy firewall in ingestCase clamping crafted safe-auto actions', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });

    // Low-urgency (P2), no conflicts, needsHumanTriage: false — sensitive actions STILL clamped!
    const lowUrgencyIngest = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_firewall_p2',
        needsHumanTriage: false,
        conflictWarnings: [],
        case: makeGuestCase({
          id: 'cas_firewall_p2',
          unitId: 'unt-firewall-p2',
          urgency: {
            level: 'P2',
            baseLevel: 'P2',
            modifiers: [],
            reason: 'Standard inconvenience'
          },
          proposedActions: [
            {
              id: 'act_fw_refund',
              type: 'refund-review',
              team: 'finance',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Auto-approve refund'
            },
            {
              id: 'act_fw_reset',
              type: 'reset-access-code',
              team: 'property-management',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Auto-reset access code'
            },
            {
              id: 'act_fw_relocate',
              type: 'relocate-guest',
              team: 'guest-support',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Auto-relocate guest'
            },
            {
              id: 'act_fw_late',
              type: 'approve-late-checkout',
              team: 'guest-support',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Auto-approve late checkout'
            },
            {
              id: 'act_fw_clean',
              type: 'schedule-cleaning',
              team: 'cleaning',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Auto-schedule cleaning'
            },
            {
              id: 'act_fw_msg_p2',
              type: 'message-guest',
              team: 'guest-support',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Send low-risk confirmation'
            }
          ]
        }),
        subTicketDrafts: [
          {
            key: 'maintenance',
            team: 'maintenance',
            title: 'Check fixture',
            summary: 'Inspect reported fixture.',
            urgency: 'P2',
            blockedByKeys: [],
            requiredBeforeExecution: false,
            proposedActions: [
              {
                id: 'act_sub_fw_maint',
                type: 'dispatch-maintenance',
                team: 'maintenance',
                risk: 'safe-auto',
                status: 'proposed',
                label: 'Auto-dispatch technician'
              },
              {
                id: 'act_sub_fw_refund',
                type: 'refund-review',
                team: 'finance',
                risk: 'needs-approval',
                status: 'proposed',
                label: 'Review refund on sub-ticket'
              }
            ],
            evidenceRefs: []
          }
        ]
      })
    );

    const byId = (id: string) =>
      lowUrgencyIngest.ticket.proposedActions.find((a) => a.id === id);
    expect(byId('act_fw_refund')?.risk).toBe('human-only');
    expect(byId('act_fw_reset')?.risk).toBe('needs-approval');
    expect(byId('act_fw_relocate')?.risk).toBe('needs-approval');
    expect(byId('act_fw_late')?.risk).toBe('needs-approval');
    expect(byId('act_fw_clean')?.risk).toBe('needs-approval');
    // Benign message-guest on P2 with zero conflicts and needsHumanTriage=false may stay safe-auto
    expect(byId('act_fw_msg_p2')?.risk).toBe('safe-auto');

    // Sub-ticket proposedActions are clamped too
    const subActs = lowUrgencyIngest.ticket.subTickets[0]!.proposedActions;
    expect(subActs.find((a) => a.id === 'act_sub_fw_maint')?.risk).toBe('needs-approval');
    expect(subActs.find((a) => a.id === 'act_sub_fw_refund')?.risk).toBe('human-only');

    // Persisted GuestCase also stores clamped risks
    expect(lowUrgencyIngest.case.proposedActions.find((a) => a.id === 'act_fw_refund')?.risk).toBe(
      'human-only'
    );

    // High urgency (P1) / conflictWarnings / needsHumanTriage downgrades ANY remaining safe-auto to needs-approval
    const highUrgencyIngest = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_firewall_p1',
        needsHumanTriage: false,
        conflictWarnings: [],
        buildingOccupancy: makeBuildingOccupancy({ buildingId: 'bld-firewall-p1' }),
        case: makeGuestCase({
          id: 'cas_firewall_p1',
          unitId: 'unt-firewall-p1',
          urgency: {
            level: 'P1',
            baseLevel: 'P1',
            modifiers: [],
            reason: 'Urgent outage'
          },
          proposedActions: [
            {
              id: 'act_fw_msg_p1',
              type: 'message-guest',
              team: 'guest-support',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Update guest on P1 outage'
            },
            {
              id: 'act_fw_notify_p1',
              type: 'notify-team',
              team: 'local-ops',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Notify local ops'
            }
          ]
        }),
        subTicketDrafts: []
      })
    );
    expect(highUrgencyIngest.created).toBe(true);
    expect(
      highUrgencyIngest.ticket.proposedActions.every((a) => a.risk === 'needs-approval')
    ).toBe(true);

    const conflictLockedIngest = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_firewall_conflict',
        needsHumanTriage: false,
        buildingOccupancy: makeBuildingOccupancy({ buildingId: 'bld-firewall-conflict' }),
        case: makeGuestCase({
          id: 'cas_firewall_conflict',
          unitId: 'unt-firewall-conflict',
          urgency: { level: 'P3', baseLevel: 'P3', modifiers: [], reason: 'Minor' },
          proposedActions: [
            {
              id: 'act_fw_msg_cnf',
              type: 'message-guest',
              team: 'guest-support',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Reply despite conflict warning'
            }
          ]
        }),
        subTicketDrafts: []
      })
    );
    expect(conflictLockedIngest.created).toBe(true);
    expect(conflictLockedIngest.ticket.proposedActions[0]?.risk).toBe('needs-approval');

    const humanTriageLockedIngest = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_firewall_triage_lock',
        needsHumanTriage: true,
        conflictWarnings: [],
        buildingOccupancy: makeBuildingOccupancy({ buildingId: 'bld-firewall-triage' }),
        case: makeGuestCase({
          id: 'cas_firewall_triage_lock',
          unitId: 'unt-firewall-triage',
          urgency: { level: 'P3', baseLevel: 'P3', modifiers: [], reason: 'Low confidence' },
          proposedActions: [
            {
              id: 'act_fw_msg_triage',
              type: 'message-guest',
              team: 'guest-support',
              risk: 'safe-auto',
              status: 'proposed',
              label: 'Reply while needsHumanTriage is true'
            }
          ]
        }),
        subTicketDrafts: []
      })
    );
    expect(humanTriageLockedIngest.created).toBe(true);
    expect(humanTriageLockedIngest.ticket.proposedActions[0]?.risk).toBe('needs-approval');
  });

  it('retroactively blocks existing open maintenance and vendor Baby Tickets when a correlated follow-up adds an owner-relations gate', () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });

    // Initial ticket has open maintenance + in-progress vendor sub-tickets (no owner-relations gate yet)
    const initial = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_retro_1',
        case: makeGuestCase({
          id: 'cas_retro_1',
          unitId: 'unt-retro-01',
          proposedActions: []
        }),
        subTicketDrafts: [
          {
            key: 'maintenance',
            team: 'maintenance',
            title: 'Inspect boiler in Loft 31',
            summary: 'Initial maintenance inspection.',
            urgency: 'P1',
            blockedByKeys: [],
            requiredBeforeExecution: false,
            proposedActions: [
              {
                id: 'act_retro_maint',
                type: 'dispatch-maintenance',
                team: 'maintenance',
                risk: 'needs-approval',
                status: 'proposed',
                label: 'Dispatch technician'
              }
            ],
            evidenceRefs: []
          },
          {
            key: 'vendor',
            team: 'vendor',
            title: 'Coordinate external heating contractor',
            summary: 'Vendor on standby.',
            urgency: 'P1',
            blockedByKeys: [],
            requiredBeforeExecution: false,
            proposedActions: [],
            evidenceRefs: []
          }
        ]
      })
    );

    const initialMaint = initial.ticket.subTickets.find((s) => s.team === 'maintenance')!;
    const initialVendor = initial.ticket.subTickets.find((s) => s.team === 'vendor')!;
    expect(initialMaint.status).toBe('open');
    expect(initialVendor.status).toBe('open');

    // Move vendor to 'in-progress' to verify retroactive blocking handles active statuses too
    service.updateSubTicket(initial.ticket.id, initialVendor.id, {
      status: 'in-progress',
      actor: 'staff:sophie'
    });

    // Follow-up correlated case introduces owner-relations with requiredBeforeExecution: true
    const followup = service.ingestCase(
      makeIntakePayload({
        idempotencyKey: 'idem_retro_2',
        case: makeGuestCase({
          id: 'cas_retro_2',
          unitId: 'unt-retro-01',
          summary: 'Boiler replacement quote 4,380 EUR exceeds owner threshold; owner sign-off required.',
          proposedActions: []
        }),
        subTicketDrafts: [
          {
            key: 'owner-relations',
            team: 'owner-relations',
            title: 'Obtain owner pre-work consent for 4,380 EUR boiler replacement',
            summary: 'Owner sign-off required before any vendor/maintenance execution.',
            urgency: 'P1',
            blockedByKeys: [],
            requiredBeforeExecution: true,
            proposedActions: [
              {
                id: 'act_retro_owner',
                type: 'inform-owner',
                team: 'owner-relations',
                risk: 'needs-approval',
                status: 'proposed',
                label: 'Send quote to owner for pre-work consent'
              }
            ],
            evidenceRefs: []
          }
        ]
      })
    );

    expect(followup.correlated).toBe(true);
    expect(followup.ticket.id).toBe(initial.ticket.id);

    const ownerSub = followup.ticket.subTickets.find((s) => s.team === 'owner-relations')!;
    const maintSub = followup.ticket.subTickets.find((s) => s.id === initialMaint.id)!;
    const vendorSub = followup.ticket.subTickets.find((s) => s.id === initialVendor.id)!;

    expect(ownerSub.status).toBe('open');
    expect(maintSub.status).toBe('blocked');
    expect(maintSub.waitingOn).toBe('owner');
    expect(maintSub.blockedByIds).toContain(ownerSub.id);
    expect(vendorSub.status).toBe('blocked');
    expect(vendorSub.waitingOn).toBe('owner');
    expect(vendorSub.blockedByIds).toContain(ownerSub.id);

    // Maintenance action is now blocked from 1-click approveAction until owner-relations is approved!
    expect(() =>
      service.approveAction(followup.ticket.id, 'act_retro_maint', { actor: 'staff:sophie' })
    ).toThrow(SubTicketBlockedError);

    const approvedOwner = service.approveAction(followup.ticket.id, 'act_retro_owner', {
      actor: 'staff:katharina'
    });
    expect(approvedOwner.unblockedSubTicketIds).toEqual(
      expect.arrayContaining([maintSub.id, vendorSub.id])
    );
  });

  it('scrubs emails, phones, bare EUR amounts, and owner titles before storing guest timeline events and checks KB global PII + rationale', async () => {
    const service = new TicketService({ now: () => new Date(BASE_TIME) });
    const { ticket } = service.ingestCase(makeIntakePayload());

    // 1. approveAction sanitizes editedDraft BEFORE storing in ticket.guestStatus AND ticket.timeline
    const leakyGuestDraft =
      'Please reach Frau Weiß at weiss@lindenhof.example or +49 30 55581920 (local 030 23125 724) about the 4,380 EUR boiler and 250€ cap, or Herr Lechner.';
    const approved = service.approveAction(ticket.id, 'act_msg_guest_1', {
      actor: 'staff:lena',
      editedDraft: leakyGuestDraft
    });

    const latestGuestEvent = approved.ticket.timeline.filter((e) => e.guestVisible).at(-1)!;
    for (const stored of [approved.ticket.guestStatus, latestGuestEvent.text]) {
      expect(stored).not.toContain('weiss@lindenhof.example');
      expect(stored).not.toContain('+49 30 55581920');
      expect(stored).not.toContain('030 23125 724');
      expect(stored).not.toContain('4,380 EUR');
      expect(stored).not.toContain('250€');
      expect(stored).not.toContain('Frau Weiß');
      expect(stored).not.toContain('Herr Lechner');
    }

    // 2. resolveTicket also scrubs guestMessage on both guestStatus and guest-update timeline entry
    const resolved = await service.resolveTicket(ticket.id, {
      actor: 'staff:lena',
      guestMessage:
        'Resolved with Herr Lechner (lechner@vienna.example, +43 1 512 3456); 180 EUR surcharge handled internally.'
    });
    const resolveGuestEvent = resolved.ticket.timeline.filter((e) => e.guestVisible).at(-1)!;
    for (const stored of [resolved.ticket.guestStatus, resolveGuestEvent.text]) {
      expect(stored).not.toContain('Herr Lechner');
      expect(stored).not.toContain('lechner@vienna.example');
      expect(stored).not.toContain('+43 1 512 3456');
      expect(stored).not.toContain('180 EUR');
    }

    // 3. sanitizeAutoDraftText uses global (/g) regexes and redacts MULTIPLE emails, phones, codes, EUR amounts, and titles
    const multiPiiText =
      'Contact Frau Weiß (weiss@lindenhof.example, +49 30 55581920) or Herr Lechner (lechner@vienna.example, +43 1 512 3456, 030 23125 724). Quotes: 250 EUR and 4,380 EUR. Codes: pin 482910, keybox 7391, *1234#, #9876#.';
    const scrubbed = sanitizeAutoDraftText(multiPiiText);
    expect(scrubbed).not.toContain('weiss@lindenhof.example');
    expect(scrubbed).not.toContain('lechner@vienna.example');
    expect(scrubbed).not.toContain('+49 30 55581920');
    expect(scrubbed).not.toContain('+43 1 512 3456');
    expect(scrubbed).not.toContain('030 23125 724');
    expect(scrubbed).not.toContain('250 EUR');
    expect(scrubbed).not.toContain('4,380 EUR');
    expect(scrubbed).not.toContain('Frau Weiß');
    expect(scrubbed).not.toContain('Herr Lechner');
    expect(scrubbed).not.toContain('482910');
    expect(scrubbed).not.toContain('7391');
    expect(scrubbed).not.toContain('*1234#');
    expect(scrubbed).not.toContain('#9876#');

    const autoProposal = buildAutoKbProposalFromTicket(resolved.ticket, multiPiiText);
    expect(autoProposal.proposedContent).not.toContain('lechner@vienna.example');
    expect(autoProposal.proposedContent).not.toContain('+43 1 512 3456');

    // 4. evaluateKbQualityDeterministic flags PII inside input.rationale
    const rationaleEmailCheck = evaluateKbQualityDeterministic(resolved.ticket, {
      title: 'Standard boiler escalation checklist',
      proposedContent:
        'Verify whether the boiler repeats error F.28 after a single reset before dispatching a qualified technician.',
      rationale: 'Approved directly by owner via weiss@lindenhof.example after weekend callout.'
    });
    expect(rationaleEmailCheck.qualityGate.piiClean).toBe(false);
    expect(rationaleEmailCheck.qualityGate.passed).toBe(false);

    const rationalePhoneCheck = evaluateKbQualityDeterministic(resolved.ticket, {
      title: 'Standard boiler escalation checklist',
      proposedContent:
        'Verify whether the boiler repeats error F.28 after a single reset before dispatching a qualified technician.',
      rationale: 'Escalated after calling +49 30 55581920 on Saturday evening.'
    });
    expect(rationalePhoneCheck.qualityGate.piiClean).toBe(false);
    expect(rationalePhoneCheck.qualityGate.passed).toBe(false);

    // 5. TicketStore path guard rejects null bytes and blank dataDir with TicketStoreError
    expect(() => new TicketStore({ dataDir: '/tmp/arbio\0evil' })).toThrow(TicketStoreError);
    expect(() => new TicketStore({ dataDir: '   ' })).toThrow(TicketStoreError);
  });
});
