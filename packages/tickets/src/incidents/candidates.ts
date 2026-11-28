import type { CoreConfig, SharedBuildingSystem } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { AffectedReservation, Case } from '../domain/case.js';
import type { ProposedCase, SubticketDraft } from '../domain/commands.js';
import { type Category, GUEST_OWNER_TEAM, PRIORITY_RANK, type Priority } from '../domain/enums.js';
import { isTerminal } from '../domain/status.js';
import { addMinutes, iso, minutesBetween, toLocal } from '../shared/time.js';

export interface SharedSystemMatch extends SharedBuildingSystem {
  readonly buildingId: string;
  readonly category: Category;
}

/** Does this unit's building run a shared system for this category (from config)? */
export const sharedSystemFor = (
  unitId: string,
  category: Category,
  data: ArbioDataSource,
  config: CoreConfig,
): SharedSystemMatch | null => {
  const buildingId = data.buildingIdOf(unitId);
  const system = buildingId ? config.sharedBuildingSystems[buildingId] : undefined;
  if (!buildingId || !system?.categories.includes(category)) return null;
  return { ...system, buildingId, category };
};

export interface BuildingScopeAssessment {
  readonly buildingId: string;
  readonly propertyId: string | null;
  readonly category: Category;
  readonly sharedSystem: SharedSystemMatch;
  readonly unitIds: readonly string[];
  readonly reason: string;
}

const isUnitLevel = (c: Case) => c.scope === 'unit' || c.scope === 'reservation';

/**
 * HOW_WE_WORK §11.2: is it the building or only this flat? A unit case is a building problem
 * when its building has a shared system for the case's category (config: sharedBuildingSystems).
 */
export const assessBuildingScope = (
  c: Case,
  data: ArbioDataSource,
  config: CoreConfig,
): BuildingScopeAssessment | null => {
  if (!isUnitLevel(c) || isTerminal(c.status) || c.parentId) return null;
  const unitId = c.refs.unitIds[0];
  if (!unitId) return null;
  const match = sharedSystemFor(unitId, c.category, data, config);
  if (!match) return null;
  return {
    buildingId: match.buildingId,
    propertyId: data.propertyIdOf(unitId) ?? null,
    category: c.category,
    sharedSystem: match,
    unitIds: data.unitsInBuilding(match.buildingId).map((u) => u.resourceId),
    reason: `${c.category} is a shared system in ${match.buildingId} (run by ${match.runBy}). Source: ${match.source}`,
  };
};

export interface IncidentCandidate {
  readonly buildingId: string;
  readonly category: Category;
  readonly caseIds: readonly string[];
  readonly existingIncidentId: string | null;
  readonly reason: string;
}

/**
 * Merge candidates: unit cases whose units share a building AND that building has a shared
 * system for the category AND the categories match, within a time window.
 */
export const findIncidentCandidates = (
  cases: readonly Case[],
  data: ArbioDataSource,
  config: CoreConfig,
  windowMinutes: number = config.incidentMergeWindowMinutes,
): readonly IncidentCandidate[] => {
  const open = cases.filter((c) => !isTerminal(c.status));
  const incidents = open.filter((c) => c.scope === 'building');
  const groups = new Map<string, Case[]>();
  for (const c of open) {
    if (!isUnitLevel(c) || c.parentId) continue;
    const unitId = c.refs.unitIds[0];
    const match = unitId ? sharedSystemFor(unitId, c.category, data, config) : null;
    if (!match) continue;
    const key = `${match.buildingId}|${c.category}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const out: IncidentCandidate[] = [];
  for (const [key, members] of groups) {
    const [buildingId = '', category] = key.split('|') as [string, Category];
    const sorted = [...members].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const first = sorted[0];
    if (!first) continue;
    const inWindow = sorted.filter(
      (c) => minutesBetween(new Date(first.createdAt), new Date(c.createdAt)) <= windowMinutes,
    );
    const existing = incidents.find(
      (i) => i.refs.buildingId === buildingId && i.category === category,
    );
    if (inWindow.length < 2 && !existing) continue;
    out.push({
      buildingId,
      category,
      caseIds: inWindow.map((c) => c.id),
      existingIncidentId: existing?.id ?? null,
      reason: `Same building ${buildingId}, shared ${category} system, within ${windowMinutes} min`,
    });
  }
  return out;
};

const maxPriority = (ps: readonly Priority[]): Priority =>
  ps.reduce<Priority>((a, b) => (PRIORITY_RANK[b] > PRIORITY_RANK[a] ? b : a), 'medium');

const CATEGORY_LABEL: Partial<Record<Category, string>> = {
  heating_hot_water: 'no heating / hot water',
  water: 'no water',
  power: 'power cut',
  access: 'building door / access',
};

/**
 * A building-scope incident with one responsible team (local Property Management), linking
 * every guest in the building now or arriving soon. The incident holds the building-side work
 * (building management); each guest gets a live child case (proposeIncidentChildCase) owned
 * by Guest Communication, where that guest is told what applies to them.
 */
export const proposeBuildingIncident = (
  assessment: BuildingScopeAssessment,
  sources: readonly Case[],
  data: ArbioDataSource,
  now: Date,
  config: CoreConfig,
): ProposedCase => {
  const firstUnit = assessment.unitIds[0] ?? '';
  const resolved = data.resolveUnit(firstUnit);
  const tz = resolved?.timeZone ?? 'Europe/Berlin';
  const reporterIds = new Set(sources.flatMap((c) => c.refs.reservationIds));
  const stays = data.activeAndUpcoming(
    { buildingId: assessment.buildingId },
    now,
    addMinutes(now, config.incidentAffectedLookaheadHours * 60),
  );
  const affectedReservations: AffectedReservation[] = stays.map((s) => ({
    reservationId: s.reservation.resourceId,
    unitId: s.reservation.unitResourceId,
    relation: reporterIds.has(s.reservation.resourceId) ? 'reporter' : s.relation,
    language: s.reservation.guest.preferredLanguage,
  }));
  const owningTeam = resolved?.region.propertyManagementTeam ?? 'property_management_de';
  const bm = resolved?.buildingManagement;
  const bmName = bm
    ? [bm.firstName, bm.lastName].filter(Boolean).join(' ')
    : assessment.sharedSystem.runBy;
  const buildingLabel =
    resolved?.unit.profile.locationInBuilding?.split(',')[0]?.trim() ?? assessment.buildingId;
  const propertyName = resolved?.property.profile?.name ?? '';
  const isEmergency = config.buildingEmergency.categories.includes(assessment.category);
  const subtickets: SubticketDraft[] = [
    {
      kind: 'contact_building_management',
      owningTeam: owningTeam,
      description: `Call the building management (${assessment.sharedSystem.runBy}) emergency line, ask for a plan and log every call (HOW_WE_WORK §11.4).`,
      externalParty: { kind: 'building_management', name: bmName },
    },
  ];
  return {
    detector: 'building_incident',
    dedupeKey: `building_incident:${assessment.buildingId}:${assessment.category}:${toLocal(now, tz).date}`,
    title:
      `${propertyName} ${buildingLabel}: ${CATEGORY_LABEL[assessment.category] ?? assessment.category} for the whole building`.trim(),
    category: assessment.category,
    priority: maxPriority(['high', ...sources.map((c) => c.priority)]),
    scope: 'building',
    unitIds: [...assessment.unitIds],
    buildingId: assessment.buildingId,
    propertyId: assessment.propertyId,
    affectedReservations,
    owningTeam,
    guestVisibility: 'always',
    isBuildingEmergency: isEmergency,
    subtickets,
    warnings: [],
    notes: [
      assessment.reason,
      'Nobody from Arbio or the cleaning partner touches heating, hot water, the lift or the building wiring (HOW_WE_WORK §11).',
    ],
    waitingReason: 'building_management',
    expectedResolutionAt: null,
  };
};

/** Dedupe key of the proactive child case for one guest of one incident. */
export const incidentChildKey = (incidentId: string, reservationId: string): string =>
  `incident_child:${incidentId}:${reservationId}`;

/**
 * A live child case for a guest affected by a building incident who did not report it (e.g.
 * Daniel, arriving tonight): owned by Guest Communication, visible to the guest at once (like
 * the incident), with one task to tell or warn that guest. No names, no codes.
 */
export const proposeIncidentChildCase = (
  incident: Case,
  guest: AffectedReservation,
  data: ArbioDataSource,
): ProposedCase => {
  const unit = data.resolveUnit(guest.unitId);
  const tz = unit?.timeZone ?? 'Europe/Berlin';
  const reservation = data.reservation(guest.reservationId);
  const checkInAt = reservation ? data.reservationTimes(reservation).checkInAt : null;
  const unitName = unit?.name ?? guest.unitId;
  const arriving = guest.relation === 'arriving';
  const task: SubticketDraft =
    arriving && checkInAt
      ? {
          kind: 'contact_guest',
          owningTeam: GUEST_OWNER_TEAM,
          description: `Warn the guest arriving ${toLocal(checkInAt, tz).date} in ${unitName} (${guest.reservationId}) before arrival.`,
          dueAt: iso(checkInAt),
        }
      : {
          kind: 'contact_guest',
          owningTeam: GUEST_OWNER_TEAM,
          description: `Tell the guest in ${unitName} (${guest.reservationId}) what applies to them and update them at least every 30 minutes (HOW_WE_WORK §11.3–4).`,
        };
  return {
    detector: 'building_incident_child',
    dedupeKey: incidentChildKey(incident.id, guest.reservationId),
    title: `${incident.title}: guest ${arriving ? 'arriving in' : 'in'} ${unitName}`,
    category: incident.category,
    priority: incident.priority,
    scope: 'reservation',
    unitIds: [guest.unitId],
    buildingId: incident.refs.buildingId,
    propertyId: incident.refs.propertyId,
    affectedReservations: [guest],
    owningTeam: GUEST_OWNER_TEAM,
    guestVisibility: 'always',
    isBuildingEmergency: false,
    subtickets: [task],
    warnings: [],
    notes: [`Proactive child case of building incident ${incident.id} (HOW_WE_WORK §11).`],
    waitingReason: null,
    expectedResolutionAt: null,
  };
};
