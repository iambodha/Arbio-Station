import type { BuildingOccupancy, ConflictWarning, ProactiveSignal, Team } from '@arbio-station/voice-contracts';
import { detectAllConflicts, detectUnitConflicts, getSupersededKbIds } from './conflicts.js';
import {
  doesEmailMatchUnit,
  extractBerlinDate,
  findActiveReservationForUnit,
  findDepartingTodayReservation,
  findNextReservationForUnit,
  getAliasesForUnit,
  loadArbioDataset,
  normalizeIsoOffsetTimestamp,
  resolveUnitHierarchyInDataset,
  resolveUnitIdInDataset
} from './loader.js';
import { getBuildingOccupancy } from './occupancy.js';
import { scanProactiveSignals } from './proactive.js';
import { findLanguageSpeaker, findLanguageSpeakers, resolveOnCallAssignee } from './roster.js';
import type {
  ArbioDataset,
  Audience,
  CheckInStep,
  CleaningRepairJob,
  ConversationRecord,
  EmailRecord,
  GuestAccessStep,
  GuestEquipmentItem,
  GuestKnowledgeArticle,
  GuestStayStatus,
  GuestUnitContext,
  KnowledgeRecord,
  NamedInstruction,
  NearbyItem,
  OccupancyOptions,
  OwnerConstraint,
  PointOfContact,
  ReservationRecord,
  RosterAssignee,
  SituationRecord,
  SmartLockDevice,
  StaffKnowledgeArticle,
  StaffStayStatus,
  StaffUnitContext,
  StayStatusResult,
  UnitConflictsEntry,
  UnitContextResult,
  UnitHierarchy,
  UnitSummary
} from './types.js';

export interface ArbioOpsStoreOptions {
  dataDir?: string;
  dataset?: ArbioDataset;
}

const STAFF_ONLY_KB_TAGS = new Set(['owner', 'history', 'internal']);

const FORBIDDEN_GUEST_LINE_PATTERNS: readonly RegExp[] = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /(?:\+\d{1,3}|\b0\d{2,3})[\s/-]?\d{2,5}[\s/-]?\d{2,6}/,
  /\bbackup\s*key(?:box)?\b.*\bcode\b/i,
  /\bkey\s*box\b.*\bcode\s*[:#]?\s*\d{4,8}\b/i,
  /\b(hv\s+brandl|hr\s+sommer|hausverwaltung|pichler|kowalczyk|malermeister|kunz|elektroblitz|schädlingsfrei|sauber\s*&\s*co|cleancrew)\b/i,
  /\b(frau\s+weiß|frau\s+weiss|frau\s+reiter|herr\s+lechner|herbert\s+lechner|mehmet\s+aksoy|sabine\s+reiter|lindenhof\s+grundbesitz)\b/i,
  /\b(abmahnung|beschwerde|beschwerden|refund|angebot|vienna\s+office|mariahilfer|spare\s+detectors|katharina\s+has|spare\s+remote|owner\s+asked|still\s+there|or\s+stefan|call\s+him|has\s+its\s+own\s+key|nicht\s+verlinken|poisoned|party\s+risk)\b/i,
  /\b(?:300|4[.,]380|180)\s*eur\b/i
];

function sanitizeInlineForGuest(text: string): string {
  return text
    .replace(/\s*\((?:HV\s+Brandl|lease\s+of\s+the\s+owner|nicht\s+verlinken[^)]*|Sophie|Owner[^)]*)\)/gi, '')
    .replace(/\btechnician\s+or\s+sophie\b/gi, 'please contact support')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sanitizeMultilineForGuest(markdown: string): string {
  const safeLines: string[] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (safeLines.length > 0 && safeLines[safeLines.length - 1] !== '') {
        safeLines.push('');
      }
      continue;
    }
    const candidate = trimmed.replace(/\s*\(HV\s+Brandl\)/gi, '');
    if (FORBIDDEN_GUEST_LINE_PATTERNS.some((pattern) => pattern.test(candidate))) {
      continue;
    }
    const cleaned = sanitizeInlineForGuest(candidate);
    if (cleaned) {
      safeLines.push(cleaned);
    }
  }
  while (safeLines.length > 0 && safeLines[safeLines.length - 1] === '') {
    safeLines.pop();
  }
  return safeLines.join('\n').trim();
}

function sanitizeOptionalForGuest(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = sanitizeMultilineForGuest(value);
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeNamedInstructionsForGuest(items?: NamedInstruction[]): NamedInstruction[] {
  if (!items || items.length === 0) return [];
  const safe: NamedInstruction[] = [];
  for (const item of items) {
    const name = sanitizeMultilineForGuest(item.name);
    const description = sanitizeMultilineForGuest(item.description);
    if (name && description) {
      safe.push({ name, description });
    }
  }
  return safe;
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9äöüß]+/i)
    .filter((token) => token.length >= 2);
}

function scoreArticleForQuery(title: string, tags: string[], body: string, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  const titleLower = title.toLowerCase();
  const tagsLower = tags.join(' ').toLowerCase();
  const bodyLower = body.toLowerCase();

  let score = 0;
  for (const token of tokens) {
    if (titleLower.includes(token)) score += 3;
    if (tagsLower.includes(token)) score += 2;
    if (bodyLower.includes(token)) score += 1;
  }
  return score;
}

function resolveArticleLayer(
  entry: KnowledgeRecord,
  hierarchy: UnitHierarchy
): 'city' | 'property' | 'building' | 'unit' | 'global' {
  for (const link of entry.links) {
    if (link.linkMode !== 'include') continue;
    if (link.resourceId === hierarchy.unit.resourceId) return 'unit';
  }
  for (const link of entry.links) {
    if (link.linkMode !== 'include') continue;
    if (link.resourceId === hierarchy.building.resourceId) return 'building';
  }
  for (const link of entry.links) {
    if (link.linkMode !== 'include') continue;
    if (link.resourceId === hierarchy.property.resourceId) return 'property';
  }
  for (const link of entry.links) {
    if (link.linkMode !== 'include') continue;
    if (link.resourceId === hierarchy.city.resourceId) return 'city';
  }
  return 'global';
}

function extractOwnerConstraints(
  hierarchy: UnitHierarchy,
  linkedKnowledge: KnowledgeRecord[]
): OwnerConstraint[] {
  const allContacts: PointOfContact[] = [
    ...(hierarchy.unit.pointOfContacts ?? []),
    ...(hierarchy.property.pointOfContacts ?? [])
  ];
  const ownerContacts = allContacts.filter((c) => c.type === 'owner');
  const uniqueOwners = new Map<string, PointOfContact>();
  for (const contact of ownerContacts) {
    const key = contact.email.toLowerCase() || `${contact.firstName} ${contact.lastName}`.trim().toLowerCase();
    if (!uniqueOwners.has(key)) {
      uniqueOwners.set(key, contact);
    }
  }

  const propertyNotes = hierarchy.property.operationalInfo?.notes ?? '';
  const unitNotes = hierarchy.unit.operationalInfo?.notes ?? '';
  const ownerKbTexts = linkedKnowledge
    .filter((k) => k.latestRevision.tags.includes('owner'))
    .map((k) => k.latestRevision.bodyMarkdown);
  const combinedNotes = [propertyNotes, unitNotes, ...ownerKbTexts].filter(Boolean).join('\n');

  const thresholdMatch = combinedNotes.match(/(?:over|above|über)\s+(\d+(?:[.,]\d+)?)\s*EUR/i);
  const repairApprovalThresholdEur = thresholdMatch?.[1]
    ? Number(thresholdMatch[1].replace(',', '.'))
    : undefined;

  const requiresPreWorkConsent =
    /(?:tell\s+him\s+before\s+anybody|wants\s+to\s+be\s+asked\s+first|before\s+any\s+technician|nobody\s+enters)/i.test(
      combinedNotes
    );

  const contactPersonMatch = combinedNotes.match(/\(\s*((?:Frau|Herr)\s+[A-ZÄÖÜa-zäöüß]+)\s*\)/);

  const constraints: OwnerConstraint[] = [];
  for (const owner of uniqueOwners.values()) {
    const ownerName = `${owner.firstName} ${owner.lastName}`.trim();
    const summaryParts: string[] = [];
    if (repairApprovalThresholdEur !== undefined) {
      summaryParts.push(`Call owner BEFORE any repair over ${repairApprovalThresholdEur} EUR`);
    }
    if (requiresPreWorkConsent) {
      summaryParts.push('Mandatory owner pre-work consent before any technician or contractor enters the flat');
    }
    if (propertyNotes) summaryParts.push(propertyNotes.replace(/\s+/g, ' ').trim());
    if (unitNotes && /owner|lechner|weiß|weiss|reiter|aksoy/i.test(unitNotes)) {
      summaryParts.push(unitNotes.replace(/\s+/g, ' ').trim());
    }

    constraints.push({
      ownerName,
      ...(contactPersonMatch?.[1] ? { contactPerson: contactPersonMatch[1] } : {}),
      email: owner.email,
      phone: owner.phone,
      ...(repairApprovalThresholdEur !== undefined ? { repairApprovalThresholdEur } : {}),
      requiresPreWorkConsent,
      summary: summaryParts.join(' | ') || `Owner: ${ownerName}`,
      source: `${hierarchy.property.resourceId}${hierarchy.unit.operationalInfo?.notes ? ` + ${hierarchy.unit.resourceId}` : ''}`
    });
  }

  return constraints;
}

function collectCheckInSteps(hierarchy: UnitHierarchy): CheckInStep[] {
  const combined: CheckInStep[] = [
    ...(hierarchy.property.accessInfo?.checkInSteps ?? []),
    ...(hierarchy.building.accessInfo?.checkInSteps ?? []),
    ...(hierarchy.unit.accessInfo?.checkInSteps ?? [])
  ];
  return combined.sort((a, b) => a.order - b.order);
}

function collectSmartLocksForHierarchy(dataset: ArbioDataset, hierarchy: UnitHierarchy): SmartLockDevice[] {
  const lockIds = new Set<string>();
  for (const step of collectCheckInSteps(hierarchy)) {
    if (step.lock?.smartLockResourceId) {
      lockIds.add(step.lock.smartLockResourceId);
    }
  }
  return dataset.smartLocks.devices.filter((d) => lockIds.has(d.resourceId));
}

function collectNearby(hierarchy: UnitHierarchy): Array<{ title: string; description: string; type: string }> {
  const raw: NearbyItem[] = [
    ...(hierarchy.unit.nearby ?? []),
    ...(hierarchy.building.nearby ?? []),
    ...(hierarchy.property.nearby ?? []),
    ...(hierarchy.city.nearby ?? [])
  ];
  const seen = new Set<string>();
  const merged: Array<{ title: string; description: string; type: string }> = [];
  for (const item of raw) {
    const key = item.title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const title = sanitizeMultilineForGuest(item.title);
    const description = sanitizeMultilineForGuest(item.description);
    if (!title || !description) continue;
    merged.push({
      title,
      description,
      type: item.type
    });
  }
  return merged;
}

function deriveQuietHours(hierarchy: UnitHierarchy, linkedKb: KnowledgeRecord[]): string | undefined {
  const sources = [
    hierarchy.property.operationalInfo?.notes ?? '',
    ...linkedKb.map((k) => k.latestRevision.bodyMarkdown)
  ].join('\n');
  const match = sources.match(/(?:quiet\s*hours?|quiet|ruhezeiten?)\s*[:\-]?\s*(\d{1,2}:\d{2}\s*(?:to|bis|-|–)\s*\d{1,2}:\d{2}(?:\s*Uhr)?)/i);
  return match?.[1] ? match[1].replace(/\s*Uhr$/i, '').trim() : undefined;
}

export class ArbioOpsStore {
  private readonly dataset: ArbioDataset;

  constructor(options?: ArbioOpsStoreOptions) {
    this.dataset = options?.dataset ?? loadArbioDataset({ dataDir: options?.dataDir });
  }

  getDataset(): ArbioDataset {
    return this.dataset;
  }

  getSnapshotTime(): string {
    return this.dataset.meta.snapshotAt;
  }

  resolveUnitId(unitIdOrAlias: string): string | null {
    return resolveUnitIdInDataset(this.dataset, unitIdOrAlias);
  }

  resolveUnitHierarchy(unitIdOrAlias: string): UnitHierarchy | null {
    return resolveUnitHierarchyInDataset(this.dataset, unitIdOrAlias);
  }

  isReservationForUnit(unitIdOrAlias: string, reservationId: string): boolean {
    if (!reservationId) return false;
    const resolvedUnitId = this.resolveUnitId(unitIdOrAlias);
    if (!resolvedUnitId) return false;
    return this.dataset.reservations.some(
      (r) => r.resourceId === reservationId && r.unitResourceId === resolvedUnitId
    );
  }

  getOwnerConstraints(unitIdOrAlias: string): OwnerConstraint[] {
    const hierarchy = this.resolveUnitHierarchy(unitIdOrAlias);
    if (!hierarchy) return [];
    const linkedKb = this.getLinkedKnowledge(hierarchy);
    return extractOwnerConstraints(hierarchy, linkedKb);
  }

  getUnitEmails(unitIdOrAlias: string): EmailRecord[] {
    const hierarchy = this.resolveUnitHierarchy(unitIdOrAlias);
    if (!hierarchy) return [];
    return this.dataset.emails
      .filter((email) => doesEmailMatchUnit(email, hierarchy))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  }

  getUnitSmartLocks(unitIdOrAlias: string): SmartLockDevice[] {
    const hierarchy = this.resolveUnitHierarchy(unitIdOrAlias);
    if (!hierarchy) return [];
    return collectSmartLocksForHierarchy(this.dataset, hierarchy);
  }

  getUnitConversations(unitIdOrAlias: string): ConversationRecord[] {
    const resolvedId = this.resolveUnitId(unitIdOrAlias);
    if (!resolvedId) return [];
    const unitResIds = new Set(
      this.dataset.reservations.filter((r) => r.unitResourceId === resolvedId).map((r) => r.resourceId)
    );
    return this.dataset.conversations
      .filter((c) => unitResIds.has(c.reservationResourceId))
      .sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt));
  }

  getSituations(unitIdOrAlias?: string): SituationRecord[] {
    if (!unitIdOrAlias) return [...this.dataset.situations];
    const resolvedId = this.resolveUnitId(unitIdOrAlias);
    if (!resolvedId) return [];
    return this.dataset.situations.filter((s) => s.refs.unitResourceIds?.includes(resolvedId));
  }

  getSituation(situationId: string): SituationRecord | null {
    return this.dataset.situations.find((s) => s.id === situationId) ?? null;
  }

  getBuildingOccupancy(unitIdOrAlias: string, options?: OccupancyOptions): BuildingOccupancy | null {
    const resolvedId = this.resolveUnitId(unitIdOrAlias);
    if (!resolvedId) return null;
    return getBuildingOccupancy(this.dataset, resolvedId, options);
  }

  detectConflicts(unitIdOrAlias: string, asOfIso?: string): ConflictWarning[] {
    const resolvedId = this.resolveUnitId(unitIdOrAlias);
    if (!resolvedId) return [];
    return detectUnitConflicts(this.dataset, resolvedId, asOfIso);
  }

  detectAllConflicts(asOfIso?: string): UnitConflictsEntry[] {
    return detectAllConflicts(this.dataset, asOfIso);
  }

  resolveOnCallAssignee(team: Team, city: string, atIso?: string): RosterAssignee {
    return resolveOnCallAssignee(this.dataset, team, city, atIso ?? this.dataset.meta.snapshotAt);
  }

  findLanguageSpeaker(language: string, atIso?: string): RosterAssignee | null {
    return findLanguageSpeaker(this.dataset, language, atIso ?? this.dataset.meta.snapshotAt);
  }

  findLanguageSpeakers(language: string, atIso?: string): RosterAssignee[] {
    return findLanguageSpeakers(this.dataset, language, atIso ?? this.dataset.meta.snapshotAt);
  }

  scanProactiveSignals(asOfIso?: string): ProactiveSignal[] {
    return scanProactiveSignals(this.dataset, asOfIso ?? this.dataset.meta.snapshotAt);
  }

  listUnitsSummary(asOfIso?: string): UnitSummary[] {
    const asOfDate = extractBerlinDate(asOfIso ?? this.dataset.meta.snapshotAt);
    const summaries: UnitSummary[] = [];

    for (const unit of this.dataset.units) {
      const hierarchy = resolveUnitHierarchyInDataset(this.dataset, unit.resourceId);
      if (!hierarchy) continue;

      const activeRes = findActiveReservationForUnit(this.dataset, unit.resourceId, asOfDate);
      const situationIds = this.dataset.situations
        .filter((s) => s.refs.unitResourceIds?.includes(unit.resourceId))
        .map((s) => s.id);

      summaries.push({
        unitId: unit.resourceId,
        idReference: unit.idReference,
        name: unit.profile.name,
        city: hierarchy.city.city,
        buildingId: hierarchy.building.resourceId,
        buildingName: hierarchy.buildingName,
        propertyId: hierarchy.property.resourceId,
        propertyName: hierarchy.propertyName,
        maxOccupancy: unit.maxOccupancy,
        maxPetsAllowed: unit.maxPetsAllowed,
        activeReservationId: activeRes?.resourceId ?? null,
        activeGuestFirstName: activeRes?.guest.firstName ?? null,
        situationIds,
        aliases: getAliasesForUnit(unit.resourceId)
      });
    }

    return summaries;
  }

  getUnitContext(unitIdOrAlias: string, audience: 'guest', query?: string, asOfIso?: string): GuestUnitContext | null;
  getUnitContext(unitIdOrAlias: string, audience: 'staff', query?: string, asOfIso?: string): StaffUnitContext | null;
  getUnitContext(unitIdOrAlias: string, audience: Audience, query?: string, asOfIso?: string): UnitContextResult | null;
  getUnitContext(
    unitIdOrAlias: string,
    audience: Audience,
    query?: string,
    asOfIso?: string
  ): UnitContextResult | null {
    const hierarchy = this.resolveUnitHierarchy(unitIdOrAlias);
    if (!hierarchy) return null;

    const effectiveAsOf = normalizeIsoOffsetTimestamp(asOfIso, this.dataset.meta.snapshotAt);
    const asOfDate = extractBerlinDate(effectiveAsOf);
    const conflicts = detectUnitConflicts(this.dataset, hierarchy.unit.resourceId, effectiveAsOf);
    const supersededKbIds = getSupersededKbIds(conflicts);
    const linkedKb = this.getLinkedKnowledge(hierarchy);
    const guestContext = this.buildGuestUnitContext(hierarchy, linkedKb, supersededKbIds, query);

    if (audience === 'guest') {
      return guestContext;
    }

    const emails = this.getUnitEmails(hierarchy.unit.resourceId);
    const unreadEmails = emails.filter((e) => !e.read);
    const unitJobs = this.dataset.jobs.filter((j) => j.unitResourceId === hierarchy.unit.resourceId);
    const openJobs = unitJobs
      .filter((j) => j.status.toLowerCase() !== 'finished' && j.status.toLowerCase() !== 'cancelled')
      .sort((a, b) => (a.scheduledDate ?? '9999-99-99').localeCompare(b.scheduledDate ?? '9999-99-99'));
    const recentJobs = unitJobs
      .filter((j) => j.status.toLowerCase() === 'finished')
      .sort((a, b) => (b.finishedAt ?? b.scheduledDate ?? '').localeCompare(a.finishedAt ?? a.scheduledDate ?? ''))
      .slice(0, 10);

    const activeReservation = findActiveReservationForUnit(this.dataset, hierarchy.unit.resourceId, asOfDate);
    const nextReservation = findNextReservationForUnit(
      this.dataset,
      hierarchy.unit.resourceId,
      activeReservation?.departureDate ?? asOfDate,
      activeReservation?.resourceId
    );
    const buildingOccupancy = getBuildingOccupancy(this.dataset, hierarchy.unit.resourceId, {
      asOf: effectiveAsOf
    });

    const queryTokens = query ? tokenizeQuery(query) : [];
    const staffArticles: StaffKnowledgeArticle[] = linkedKb.map((entry) => {
      const layer = resolveArticleLayer(entry, hierarchy);
      const relevanceScore = scoreArticleForQuery(
        entry.latestRevision.title,
        entry.latestRevision.tags,
        entry.latestRevision.bodyMarkdown,
        queryTokens
      );
      return {
        resourceId: entry.resourceId,
        title: entry.latestRevision.title,
        body: entry.latestRevision.bodyMarkdown,
        tags: [...entry.latestRevision.tags],
        layer,
        aiEligible: entry.aiEligible,
        revision: entry.latestRevision.revision,
        createdAt: entry.latestRevision.createdAt,
        supersededByConflict: supersededKbIds.has(entry.resourceId),
        ...(queryTokens.length > 0 ? { relevanceScore } : {})
      };
    });

    if (queryTokens.length > 0) {
      staffArticles.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));
    }

    const contactsMap = new Map<string, PointOfContact>();
    for (const contact of [
      ...(hierarchy.unit.pointOfContacts ?? []),
      ...(hierarchy.property.pointOfContacts ?? [])
    ]) {
      const key = `${contact.type}:${contact.email.toLowerCase()}`;
      if (!contactsMap.has(key)) contactsMap.set(key, contact);
    }

    const staffContext: StaffUnitContext = {
      audience: 'staff',
      unitId: hierarchy.unit.resourceId,
      unitName: hierarchy.unit.profile.name,
      unitNumber: hierarchy.unit.profile.unitNumber,
      propertyId: hierarchy.property.resourceId,
      propertyName: hierarchy.propertyName,
      buildingId: hierarchy.building.resourceId,
      buildingName: hierarchy.buildingName,
      cityId: hierarchy.city.resourceId,
      city: hierarchy.city.city,
      country: hierarchy.city.country,
      hierarchy,
      guestSafeSummary: guestContext,
      wifi: guestContext.wifi,
      operationalNotes: {
        city: hierarchy.city.operationalInfo?.notes ?? null,
        property: hierarchy.property.operationalInfo?.notes ?? null,
        building: hierarchy.building.operationalInfo?.notes ?? null,
        unit: hierarchy.unit.operationalInfo?.notes ?? null
      },
      pointOfContacts: [...contactsMap.values()],
      ownerConstraints: extractOwnerConstraints(hierarchy, linkedKb),
      smartLocks: collectSmartLocksForHierarchy(this.dataset, hierarchy),
      emails,
      unreadEmails,
      openJobs,
      recentJobs,
      knowledgeArticles: staffArticles,
      conflictWarnings: conflicts,
      activeReservation,
      nextReservation,
      buildingOccupancy,
      situations: this.getSituations(hierarchy.unit.resourceId),
      recentConversations: this.getUnitConversations(hierarchy.unit.resourceId).slice(0, 5)
    };

    return staffContext;
  }

  getStayStatus(
    input: { unitId?: string; reservationId?: string },
    audience: 'guest',
    asOfIso?: string
  ): GuestStayStatus | null;
  getStayStatus(
    input: { unitId?: string; reservationId?: string },
    audience: 'staff',
    asOfIso?: string
  ): StaffStayStatus | null;
  getStayStatus(
    input: { unitId?: string; reservationId?: string },
    audience: Audience,
    asOfIso?: string
  ): StayStatusResult | null;
  getStayStatus(
    input: { unitId?: string; reservationId?: string },
    audience: Audience,
    asOfIso?: string
  ): StayStatusResult | null {
    const effectiveAsOf = normalizeIsoOffsetTimestamp(asOfIso, this.dataset.meta.snapshotAt);
    const asOfDate = extractBerlinDate(effectiveAsOf);

    let reservation: ReservationRecord | null = null;
    let resolvedUnitId: string | null = null;

    if (input.reservationId) {
      reservation = this.dataset.reservations.find((r) => r.resourceId === input.reservationId) ?? null;
      if (!reservation) return null;
      if (input.unitId !== undefined) {
        const resolvedInputUnitId = this.resolveUnitId(input.unitId);
        if (!resolvedInputUnitId || reservation.unitResourceId !== resolvedInputUnitId) {
          return null;
        }
      }
      resolvedUnitId = reservation.unitResourceId;
    } else if (input.unitId) {
      resolvedUnitId = this.resolveUnitId(input.unitId);
      if (!resolvedUnitId) return null;
      reservation =
        findActiveReservationForUnit(this.dataset, resolvedUnitId, asOfDate) ??
        findNextReservationForUnit(this.dataset, resolvedUnitId, asOfDate);
    } else {
      return null;
    }

    const hierarchy = this.resolveUnitHierarchy(resolvedUnitId);
    if (!hierarchy) return null;

    const departingToday = findDepartingTodayReservation(this.dataset, hierarchy.unit.resourceId, asOfDate);
    const nextRes = findNextReservationForUnit(
      this.dataset,
      hierarchy.unit.resourceId,
      reservation?.departureDate ?? asOfDate,
      reservation?.resourceId
    );
    const sameDayTurnover = Boolean(reservation && nextRes && nextRes.arrivalDate === reservation.departureDate);

    const openJobs: CleaningRepairJob[] = this.dataset.jobs
      .filter((j) => {
        if (j.unitResourceId !== hierarchy.unit.resourceId) return false;
        const st = j.status.toLowerCase();
        if (st === 'finished' || st === 'cancelled') return false;
        if (j.scheduledDate && reservation && j.scheduledDate > reservation.departureDate) {
          return false;
        }
        return true;
      })
      .sort((a, b) => (a.scheduledDate ?? '9999-99-99').localeCompare(b.scheduledDate ?? '9999-99-99'));

    const smartLockDevices = collectSmartLocksForHierarchy(this.dataset, hierarchy);
    const hasSmartLock = smartLockDevices.length > 0;
    const accessCodes = reservation
      ? this.dataset.smartLocks.accessCodes.filter((c) => c.reservationResourceId === reservation.resourceId)
      : [];

    if (audience === 'guest') {
      const primaryCode =
        accessCodes.find((c) => c.status === 'active') ??
        accessCodes.find((c) => c.status === 'scheduled') ??
        accessCodes[0];

      let codeStatus: GuestStayStatus['accessCodeStatus']['status'] = 'not-issued';
      let note = 'Check-in access details are sent in your check-in message.';
      let guestCode: string | undefined;

      if (!hasSmartLock) {
        codeStatus = 'physical-key';
        note = 'This apartment uses physical key access; please follow the check-in instructions in your booking message.';
      } else if (primaryCode) {
        const st = primaryCode.status.toLowerCase();
        if (st === 'active') {
          codeStatus = 'active';
          guestCode = primaryCode.code;
          note = 'Your personal access code is currently active for your stay.';
        } else if (st === 'scheduled') {
          codeStatus = 'scheduled';
          guestCode = primaryCode.code;
          note = `Your personal access code is scheduled to activate at check-in (${primaryCode.validFrom}).`;
        } else if (st === 'expired') {
          codeStatus = 'expired';
          note = 'The access code for this reservation has expired.';
        }
      }

      const guestStay: GuestStayStatus = {
        audience: 'guest',
        unitId: hierarchy.unit.resourceId,
        unitName: hierarchy.unit.profile.name,
        asOf: effectiveAsOf,
        hasActiveOrUpcomingReservation: reservation !== null,
        reservation: reservation
          ? {
              reservationId: reservation.resourceId,
              guestFirstName: reservation.guest.firstName,
              lifecycleState: reservation.lifecycleState,
              arrivalDate: reservation.arrivalDate,
              departureDate: reservation.departureDate,
              checkInTime: reservation.checkInTime,
              checkOutTime: reservation.checkOutTime,
              guestCount: reservation.guest.composition.numberOfGuests,
              pets: reservation.guest.composition.pets,
              preferredLanguage: reservation.guest.preferredLanguage
            }
          : null,
        nextArrival: nextRes
          ? {
              arrivalDate: nextRes.arrivalDate,
              checkInTime: nextRes.checkInTime,
              sameDayTurnover
            }
          : null,
        openJobs: openJobs.map((j) => ({
          department: j.department,
          status: j.status,
          scheduledDate: j.scheduledDate,
          scheduledTime: j.scheduledTime
        })),
        accessCodeStatus: {
          hasSmartLock,
          status: codeStatus,
          ...(guestCode ? { code: guestCode } : {}),
          ...(primaryCode && codeStatus !== 'expired'
            ? { validFrom: primaryCode.validFrom, validUntil: primaryCode.validUntil }
            : {}),
          note
        }
      };

      return guestStay;
    }

    const staffStay: StaffStayStatus = {
      audience: 'staff',
      unitId: hierarchy.unit.resourceId,
      unitName: hierarchy.unit.profile.name,
      asOf: effectiveAsOf,
      hasActiveOrUpcomingReservation: reservation !== null,
      reservation,
      departingTodayReservation:
        departingToday && departingToday.resourceId !== reservation?.resourceId ? departingToday : null,
      nextArrival: nextRes
        ? {
            reservationId: nextRes.resourceId,
            guestFullName: nextRes.guest.fullName,
            arrivalDate: nextRes.arrivalDate,
            departureDate: nextRes.departureDate,
            checkInTime: nextRes.checkInTime,
            guestCount: nextRes.guest.composition.numberOfGuests,
            pets: nextRes.guest.composition.pets,
            sameDayTurnover
          }
        : null,
      openJobs,
      accessCodes,
      smartLockDevices,
      conflictWarnings: detectUnitConflicts(this.dataset, hierarchy.unit.resourceId, effectiveAsOf)
    };

    return staffStay;
  }

  private getLinkedKnowledge(hierarchy: UnitHierarchy): KnowledgeRecord[] {
    const validIds = new Set<string>([
      hierarchy.city.resourceId,
      hierarchy.property.resourceId,
      hierarchy.building.resourceId,
      hierarchy.unit.resourceId
    ]);

    return this.dataset.knowledge.filter((entry) => {
      if (entry.status !== 'published') return false;
      if (entry.links.length === 0) return false;
      return entry.links.some((link) => link.linkMode === 'include' && validIds.has(link.resourceId));
    });
  }

  private buildGuestUnitContext(
    hierarchy: UnitHierarchy,
    linkedKb: KnowledgeRecord[],
    supersededKbIds: Set<string>,
    query?: string
  ): GuestUnitContext {
    const { city, property, building, unit } = hierarchy;
    const mergedHouseRules = unit.houseRules ?? property.houseRules ?? {};
    const checkOutTime = sanitizeOptionalForGuest(mergedHouseRules.checkOutTime) ?? '11:00';
    const quietHours = sanitizeOptionalForGuest(deriveQuietHours(hierarchy, linkedKb));

    const wifiSsid = sanitizeOptionalForGuest(unit.profile.wifiDetails?.ssid);
    const wifiPassword = sanitizeOptionalForGuest(unit.profile.wifiDetails?.password);
    const wifiRouterLocation = sanitizeOptionalForGuest(unit.profile.wifiDetails?.routerLocation);
    const wifiInstructions = sanitizeOptionalForGuest(unit.profile.wifiDetails?.instructions);
    const wifi =
      wifiSsid && wifiPassword
        ? {
            ssid: wifiSsid,
            password: wifiPassword,
            ...(wifiRouterLocation ? { routerLocation: wifiRouterLocation } : {}),
            ...(wifiInstructions ? { instructions: wifiInstructions } : {}),
            source: 'units.json'
          }
        : null;

    const accessSteps: GuestAccessStep[] = collectCheckInSteps(hierarchy)
      .filter((step) => step.lock?.isVisible !== false)
      .map((step) => ({
        order: step.order,
        name: sanitizeMultilineForGuest(step.name),
        accessPoint: step.accessPoint,
        instructions: step.accessMethods
          .map((m) => sanitizeMultilineForGuest(m.instructions))
          .filter((text) => text.length > 0)
      }))
      .filter((step) => step.name.length > 0 && step.instructions.length > 0);

    const equipment: GuestEquipmentItem[] = (unit.equipmentAndAmenities ?? [])
      .filter((item) => !item.suppressed)
      .map((item) => ({
        name: sanitizeMultilineForGuest(item.name),
        location: sanitizeOptionalForGuest(item.location) ?? null,
        status: item.status,
        instructions: sanitizeNamedInstructionsForGuest(item.instructions)
      }))
      .filter((item) => item.name.length > 0);

    const outOfOrderNames = new Set(
      equipment.filter((e) => e.status !== 'operational').map((e) => e.name.toLowerCase())
    );
    let safeLaundry = sanitizeOptionalForGuest(unit.profile.facilities?.laundry);
    if (safeLaundry && outOfOrderNames.has('washing machine') && /washing\s*machine/i.test(safeLaundry)) {
      safeLaundry = `${safeLaundry} (note: washing machine is currently out of order)`;
    }

    const parkingText = sanitizeOptionalForGuest(
      unit.accessInfo?.parking?.instructions ??
        unit.profile.facilities?.parking ??
        property.accessInfo?.parking?.instructions
    );

    const elevatorInfo = building.otherDetails?.elevator;
    const elevatorText =
      elevatorInfo && typeof elevatorInfo === 'object' && elevatorInfo.available
        ? sanitizeOptionalForGuest(elevatorInfo.instructions ?? 'Elevator available')
        : undefined;

    const queryTokens = query ? tokenizeQuery(query) : [];
    const guestArticles: GuestKnowledgeArticle[] = [];

    for (const entry of linkedKb) {
      if (!entry.aiEligible) continue;
      if (supersededKbIds.has(entry.resourceId)) continue;
      if (entry.latestRevision.tags.some((t) => STAFF_ONLY_KB_TAGS.has(t.toLowerCase()))) continue;

      const sanitizedTitle = sanitizeMultilineForGuest(entry.latestRevision.title);
      const sanitizedBody = sanitizeMultilineForGuest(entry.latestRevision.bodyMarkdown);
      if (!sanitizedTitle || !sanitizedBody) continue;

      const relevanceScore = scoreArticleForQuery(
        sanitizedTitle,
        entry.latestRevision.tags,
        sanitizedBody,
        queryTokens
      );

      guestArticles.push({
        resourceId: entry.resourceId,
        title: sanitizedTitle,
        body: sanitizedBody,
        tags: [...entry.latestRevision.tags],
        layer: resolveArticleLayer(entry, hierarchy),
        ...(queryTokens.length > 0 ? { relevanceScore } : {})
      });
    }

    if (queryTokens.length > 0) {
      guestArticles.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));
    }

    const guestFaqs = (unit.operationalInfo?.faqs ?? [])
      .filter((faq) => !faq.category || faq.category === 'guest')
      .map((faq) => ({
        title: sanitizeMultilineForGuest(faq.title),
        description: sanitizeMultilineForGuest(faq.description)
      }))
      .filter((faq) => faq.title.length > 0 && faq.description.length > 0);

    const safeWasteSeparationInfo = sanitizeOptionalForGuest(
      mergedHouseRules.garbageDisposal?.wasteSeparationInfo
    );
    const trashLocation = sanitizeOptionalForGuest(
      mergedHouseRules.garbageDisposal?.trashLocationInstructions
        ?.map((i) => sanitizeMultilineForGuest(i.description))
        .filter((text) => text.length > 0)
        .join(' ')
    );
    const safeCheckOutInstructions = sanitizeNamedInstructionsForGuest(mergedHouseRules.checkOutInstructions);
    const safeFireSafety = sanitizeNamedInstructionsForGuest(mergedHouseRules.fireSafetyInstructions);
    const safeFirstAid = sanitizeNamedInstructionsForGuest(mergedHouseRules.firstAidInstructions);

    const safeTrash = sanitizeOptionalForGuest(unit.profile.facilities?.trash);
    const safeStorage = sanitizeOptionalForGuest(unit.profile.facilities?.storage);
    const safeHeating = sanitizeOptionalForGuest(unit.profile.technical?.heating);
    const safeBoiler = sanitizeOptionalForGuest(unit.profile.technical?.boiler);
    const safeElectrical = sanitizeOptionalForGuest(unit.profile.technical?.electrical);
    const safeCityNotes = sanitizeOptionalForGuest(city.operationalInfo?.notes);

    const petsPolicy =
      unit.maxPetsAllowed > 0
        ? `Up to ${unit.maxPetsAllowed} pet allowed (pet fee may apply).`
        : 'Pets are not allowed in this apartment.';

    return {
      audience: 'guest',
      unitId: unit.resourceId,
      unitName: unit.profile.name,
      unitNumber: unit.profile.unitNumber,
      propertyName: hierarchy.propertyName,
      buildingName: hierarchy.buildingName,
      city: city.city,
      country: city.country,
      address: {
        fullAddress: property.profile.address.fullAddress,
        publicAddress: property.profile.address.publicAddress,
        street: property.profile.address.street,
        houseNumber: property.profile.address.houseNumber,
        zipCode: property.profile.address.zipCode,
        city: property.profile.address.city
      },
      locationInBuilding: sanitizeMultilineForGuest(unit.profile.locationInBuilding),
      floor: unit.profile.floor,
      areaSqm: unit.profile.area,
      maxOccupancy: unit.maxOccupancy,
      bedrooms: unit.bedrooms,
      bathrooms: unit.bathrooms,
      petsAllowed: unit.maxPetsAllowed > 0,
      maxPetsAllowed: unit.maxPetsAllowed,
      checkInTime: '15:00',
      checkOutTime,
      wifi,
      accessSteps,
      houseRules: {
        checkOutTime,
        ...(quietHours ? { quietHours } : {}),
        petsPolicy,
        checkOutInstructions: safeCheckOutInstructions,
        ...(mergedHouseRules.garbageDisposal
          ? {
              garbageDisposal: {
                ...(safeWasteSeparationInfo ? { wasteSeparationInfo: safeWasteSeparationInfo } : {}),
                ...(trashLocation ? { trashLocation } : {})
              }
            }
          : {}),
        fireSafety: safeFireSafety,
        firstAid: safeFirstAid
      },
      facilities: {
        ...(safeTrash ? { trash: safeTrash } : {}),
        ...(parkingText ? { parking: parkingText } : {}),
        ...(safeLaundry ? { laundry: safeLaundry } : {}),
        ...(safeStorage ? { storage: safeStorage } : {}),
        ...(elevatorText ? { elevator: elevatorText } : {})
      },
      equipment,
      technicalGuidance: {
        ...(safeHeating ? { heating: safeHeating } : {}),
        ...(safeBoiler ? { boiler: safeBoiler } : {}),
        ...(safeElectrical ? { electrical: safeElectrical } : {}),
        faqs: guestFaqs
      },
      nearby: collectNearby(hierarchy),
      ...(safeCityNotes ? { cityNotes: safeCityNotes } : {}),
      knowledgeArticles: guestArticles
    };
  }
}

export function createArbioOpsStore(options?: ArbioOpsStoreOptions): ArbioOpsStore {
  return new ArbioOpsStore(options);
}
