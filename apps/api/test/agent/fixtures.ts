import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Case,
  CaseSchema,
  type ConversationTurn,
  ConversationTurnSchema,
  type EvidenceItem,
  EvidenceItemSchema,
  type Problem,
  type ProblemCategory,
  ProblemSchema,
  type Property,
  PropertySchema,
  type RequestContext,
  type Reservation,
  ReservationSchema,
  SCOPES,
  type Scope,
  type Unit,
  UnitSchema,
} from '@arbio-station/contracts';
import {
  createFakeCasePort,
  createFakeContextPort,
  createFakeHistoryPort,
  type FakeWorld,
} from '../../src/agent/index.js';
import type { CaseRecord } from '../../src/agent/ports.js';
import { DEFAULT_DATA_DIR as ARBIO_DATA_DIR } from '../../src/paths.js';

/** Test fixtures built from the read-only Arbio data pack (never modified). */
export const TENANT = 'ten_arbio000001' as RequestContext['tenantId'];
export const OTHER_TENANT = 'ten_other0000001' as RequestContext['tenantId'];
export const NOW = '2026-11-28T09:30:00.000Z';

const pack = <T>(file: string): T =>
  JSON.parse(readFileSync(join(ARBIO_DATA_DIR, file), 'utf8')) as T;

interface PackReservation {
  resourceId: string;
  unitResourceId: string;
  arrivalDate: string;
  departureDate: string;
  checkInTime: string;
  checkOutTime: string;
  channelName: string;
  lifecycleState: string;
  guest: {
    language?: string;
    composition?: { adults?: number; children?: number; infants?: number };
  };
}
interface PackUnit {
  resourceId: string;
  parent: string;
  pmsId: string;
  listingType: string;
  maxOccupancy: number;
  bedrooms: number;
  profile: { name?: string };
}
interface PackProperty {
  resourceId: string;
  layer: 'city' | 'property' | 'building';
  pmsId: string;
  parent: string | null;
  city?: string;
}
interface PackMessage {
  id: string;
  body: string | null;
  isIncoming: boolean;
  date?: string;
}
interface PackConversation {
  id: string;
  reservationResourceId: string;
  messages: PackMessage[];
}
interface PackKnowledge {
  resourceId: string;
  aiEligible: boolean;
  latestRevision: { title: string; bodyMarkdown: string };
}
export interface PackSituation {
  id: string;
  title: string;
  whatIsGoingOn: string;
  refs: { unitResourceIds: string[]; reservationResourceIds: string[] };
  whatCanStillHappen: { at: string; kind: string; by: string; text: string }[];
}

export const reservationsPack = pack<PackReservation[]>('reservations.json');
const unitsPack = pack<PackUnit[]>('units.json');
const propertiesPack = pack<PackProperty[]>('properties.json');
const conversationsPack = pack<PackConversation[]>('conversations.json');
const knowledgePack = pack<PackKnowledge[]>('knowledge.json');
export const situations = pack<PackSituation[]>('situations.json');

/** Deterministic Station id from any external key. */
export const idOf = (prefix: string, key: string) =>
  `${prefix}_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

const utc = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

const propertyByPms = new Map(propertiesPack.map((p) => [p.pmsId, p]));

export const toProperty = (p: PackProperty): Property =>
  PropertySchema.parse({
    id: p.resourceId,
    tenantId: TENANT,
    layer: p.layer,
    parentId: p.parent ? (propertyByPms.get(p.parent)?.resourceId ?? null) : null,
    name: `${p.layer} ${p.resourceId}`,
    address: null,
    timeZone: 'Europe/Berlin',
    updatedAt: null,
  });

export const toUnit = (u: PackUnit): Unit => {
  const parent = propertyByPms.get(u.parent);
  return UnitSchema.parse({
    id: u.resourceId,
    tenantId: TENANT,
    propertyId: parent?.resourceId ?? 'prp-unknown0',
    buildingId: parent?.layer === 'building' ? parent.resourceId : null,
    name: u.profile.name ?? u.resourceId,
    unitType: u.listingType,
    locationInBuilding: null,
    maxOccupancy: u.maxOccupancy,
    bedrooms: u.bedrooms,
    timeZone: 'Europe/Berlin',
  });
};

export const toReservation = (r: PackReservation): Reservation => {
  const unit = toUnit(unitsPack.find((u) => u.resourceId === r.unitResourceId) as PackUnit);
  const c = r.guest.composition ?? {};
  return ReservationSchema.parse({
    id: r.resourceId,
    tenantId: TENANT,
    guestId: null,
    unitId: unit.id,
    propertyId: unit.propertyId,
    buildingId: unit.buildingId,
    status: r.lifecycleState === 'completed' ? 'checked_out' : 'checked_in',
    checkIn: { date: r.arrivalDate, time: r.checkInTime, at: utc(r.arrivalDate, r.checkInTime) },
    checkOut: {
      date: r.departureDate,
      time: r.checkOutTime,
      at: utc(r.departureDate, r.checkOutTime),
    },
    timeZone: 'Europe/Berlin',
    channel: r.channelName || 'direct',
    bookingReference: null,
    party: { adults: c.adults ?? 1, children: c.children ?? 0, infants: c.infants ?? 0 },
    language: r.guest.language && /^[a-z]{2}$/.test(r.guest.language) ? r.guest.language : null,
    updatedAt: NOW,
  });
};

const CATEGORY_OF: Readonly<Record<string, ProblemCategory>> = {
  S01: 'heating_hot_water',
  S02: 'access',
  S03: 'mould_damp',
  S04: 'heating_hot_water',
  S05: 'parking',
  S06: 'stay_change',
  S07: 'stay_change',
  S08: 'access',
  S09: 'internet',
  S10: 'noise',
  S11: 'pests',
  S12: 'other',
  S13: 'other',
  S14: 'item_request',
};

const messageEvidence = (rsv: string): EvidenceItem[] =>
  conversationsPack
    .filter((c) => c.reservationResourceId === rsv)
    .flatMap((c) => c.messages.filter((m) => m.body).map((m) => ({ c, m })))
    .slice(-8)
    .map(({ c, m }, i) =>
      EvidenceItemSchema.parse({
        evidenceId: `evd_${m.id.replace(/-/g, '')}`,
        sourceId: `src_${c.id.replace(/-/g, '')}`,
        sourceType: 'message',
        kind: 'conversation',
        title: m.isIncoming ? 'Guest message' : 'Staff/automation message',
        excerpt: (m.body ?? '').slice(0, 2000),
        relevanceReason: 'Message in this reservation’s conversation',
        score: null,
        rank: i + 1,
        visibility: 'staff',
        sourceTimestamp: null,
        verifiedOutcome: null,
      }),
    );

export const knowledgeEvidence = (n = 3): EvidenceItem[] =>
  knowledgePack
    .filter((k) => k.aiEligible)
    .slice(0, n)
    .map((k, i) =>
      EvidenceItemSchema.parse({
        evidenceId: idOf('evd', k.resourceId),
        sourceId: idOf('src', k.resourceId),
        sourceType: 'knowledge_article',
        kind: 'knowledge',
        title: k.latestRevision.title,
        excerpt: k.latestRevision.bodyMarkdown.slice(0, 2000),
        relevanceReason: 'Knowledge article for this property',
        score: null,
        rank: 50 + i,
        visibility: 'guest',
        sourceTimestamp: null,
        verifiedOutcome: null,
      }),
    );

export const turnOf = (
  conversationId: string,
  text: string,
  speaker: 'guest' | 'staff' | 'assistant' = 'guest',
  key = text,
): ConversationTurn =>
  ConversationTurnSchema.parse({
    id: idOf('trn', key),
    conversationId,
    revision: 1,
    speaker,
    speakerRef: { kind: speaker === 'guest' ? 'guest' : 'staff', id: null, displayName: null },
    text: { original: text, language: null, translation: null },
    final: true,
    signal: null,
    about: { caseId: null, problemId: null },
    observedAt: NOW,
    acceptedAt: NOW,
    audio: null,
    asr: null,
    supersedesRevision: null,
    supersededByRevision: null,
    attachmentIds: [],
  });

export interface ScenarioFixture {
  readonly situation: PackSituation;
  readonly caseId: Case['id'];
  readonly problemId: Problem['id'];
  readonly record: CaseRecord;
  readonly reservation: Reservation;
  readonly unit: Unit;
  readonly firstGuestMessage: string;
  readonly evidence: EvidenceItem[];
}

/** One case per situation, with the situation's first guest message as the trigger. */
export const scenario = (situationId: string): ScenarioFixture => {
  const situation = situations.find((s) => s.id === situationId) as PackSituation;
  const rsvId = situation.refs.reservationResourceIds[0] as string;
  const reservation = toReservation(
    reservationsPack.find((r) => r.resourceId === rsvId) as PackReservation,
  );
  const unit = toUnit(unitsPack.find((u) => u.resourceId === reservation.unitId) as PackUnit);
  const caseId = `cas_${situationId.toLowerCase()}case0001` as Case['id'];
  const problemId = `prb_${situationId.toLowerCase()}prob0001` as Problem['id'];
  const conversationId = `cnv_${situationId.toLowerCase()}conv0001`;
  const category = CATEGORY_OF[situationId] ?? 'other';
  const c = CaseSchema.parse({
    id: caseId,
    tenantId: TENANT,
    title: situation.title,
    state: 'investigating',
    priority: 'medium',
    category,
    primaryProblemId: problemId,
    problemIds: [problemId],
    incidentId: null,
    scope: {
      reservationIds: [reservation.id],
      unitIds: [unit.id],
      propertyId: unit.propertyId,
      buildingId: unit.buildingId,
    },
    owner: { team: 'guest_comm_de_at', assigneeStaffId: null },
    pendingHandover: null,
    agentMode: 'assist',
    waitingOn: null,
    escalation: null,
    nextEvent: null,
    sla: { dueAt: null, risk: 'on_track' },
    conversationIds: [conversationId],
    cancellation: null,
    resolutionId: null,
    legacyTicketId: null,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  });
  const problem = ProblemSchema.parse({
    id: problemId,
    tenantId: TENANT,
    caseId,
    status: 'active',
    title: situation.title,
    fingerprint: {
      category,
      object: { kind: 'unit', ref: null, label: null },
      location: { unitId: unit.id, buildingId: unit.buildingId, room: null },
      symptom: situation.title.slice(0, 200),
      observedFrom: NOW,
      observedUntil: null,
      key: null,
    },
    facts: {
      summary: situation.whatIsGoingOn.slice(0, 2000),
      symptoms: [],
      selfHelpTried: [],
      guestImpact: 'major',
      vulnerableGuests: /child|son|daughter|asthma|baby|kids/i.test(situation.whatIsGoingOn),
      safetyRisk: false,
    },
    reservationId: reservation.id,
    unitId: unit.id,
    propertyId: unit.propertyId,
    incidentId: null,
    duplicateOfProblemId: null,
    verifierId: 'generic@1',
    resolutionId: null,
    reportCount: 1,
    firstReportedAt: NOW,
    lastReportedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
  });
  const guestEvent = situation.whatCanStillHappen.find((e) => e.kind === 'guest_message');
  const firstIncoming = conversationsPack
    .filter((k) => k.reservationResourceId === rsvId)
    .flatMap((k) => k.messages)
    .find((m) => m.isIncoming && m.body)?.body;
  const firstGuestMessage = guestEvent?.text ?? firstIncoming ?? situation.title;
  const evidence = messageEvidence(rsvId);
  return {
    situation,
    caseId,
    problemId,
    reservation,
    unit,
    firstGuestMessage,
    evidence,
    record: {
      case: c,
      problems: [problem],
      actions: [],
      incident: null,
      recentTurns: [
        turnOf(
          conversationId,
          situation.whatIsGoingOn.slice(0, 300),
          'staff',
          `${situationId}-ctx`,
        ),
      ],
    },
  };
};

export const allScopes = [...SCOPES] as Scope[];

export const staffCtx = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  tenantId: TENANT,
  actor: {
    kind: 'staff',
    staffId: 'lena.hartmann',
    team: 'guest_comm_de_at',
    roles: ['member'],
    sessionId: 'sess-1',
    mfaVerified: true,
  },
  scopes: allScopes.filter((s) => !s.startsWith('guest:')),
  correlationId: 'corr-test-0001',
  ...overrides,
});

export const voiceCtx = (overrides: Partial<RequestContext> = {}): RequestContext => ({
  ...staffCtx(),
  actor: { kind: 'service', serviceId: 'voice', keyId: 'voice-key-1' },
  ...overrides,
});

/** Ports over one or more scenarios (plus optional extra evidence / facts). */
export const worldOf = (fixtures: readonly ScenarioFixture[], extra: Partial<FakeWorld> = {}) => {
  const world: FakeWorld = {
    cases: fixtures.map((f) => f.record),
    reservations: fixtures.map((f) => f.reservation),
    units: fixtures.map((f) => f.unit),
    properties: propertiesPack.map(toProperty),
    evidence: {
      '*': knowledgeEvidence(),
      ...Object.fromEntries(fixtures.map((f) => [f.caseId, f.evidence])),
      ...extra.evidence,
    },
    resolutions: extra.resolutions ?? [],
    conversations: extra.conversations ?? [],
    facts: extra.facts ?? {},
  };
  return {
    world,
    cases: createFakeCasePort(world),
    context: createFakeContextPort(world),
    history: createFakeHistoryPort(world),
  };
};
