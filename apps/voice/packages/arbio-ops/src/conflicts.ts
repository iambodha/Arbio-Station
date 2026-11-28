import { conflictWarningSchema, type ConflictWarning } from '@arbio-station/voice-contracts';
import {
  doesEmailMatchUnit,
  resolveUnitHierarchyInDataset
} from './loader.js';
import type {
  ArbioDataset,
  CleaningRepairJob,
  EmailRecord,
  KnowledgeRecord,
  UnitConflictsEntry,
  UnitHierarchy
} from './types.js';

/**
 * Precedence order enforced by this conflict resolver:
 * 1. Live Telemetry / Active Unread Authoritative Email
 * 2. Unit Record (`units.json`)
 * 3. Recent Completed Maintenance Job (`cleaning_and_repairs.json`)
 * 4. Published KB (`knowledge.json`)
 */

function getLinkedKnowledgeForHierarchy(dataset: ArbioDataset, hierarchy: UnitHierarchy): KnowledgeRecord[] {
  const validResourceIds = new Set<string>([
    hierarchy.city.resourceId,
    hierarchy.property.resourceId,
    hierarchy.building.resourceId,
    hierarchy.unit.resourceId
  ]);

  return dataset.knowledge.filter((entry) => {
    if (entry.status !== 'published') return false;
    return entry.links.some(
      (link) => link.linkMode === 'include' && validResourceIds.has(link.resourceId)
    );
  });
}

function extractBackupKeyboxCode(text: string): string | null {
  const match = text.match(/(?:backup\s*key(?:box)?|key\s*box)[^.\n]*?\bcode\s*[:#]?\s*(\d{4,8}#?)/i);
  return match?.[1] ?? null;
}

function extractWifiSsidFromMarkdown(markdown: string): string | null {
  const match = markdown.match(/\b(?:WLAN|Wi-?Fi|SSID)\s*[:\-]\s*\**([A-Za-z0-9._-]+)\**/i);
  return match?.[1] ?? null;
}

function extractRouterFromMarkdown(markdown: string): string | null {
  const match = markdown.match(/\bRouter\s*[:\-]\s*([^\n.,;]+)/i);
  return match?.[1]?.trim() ?? null;
}

function extractDoorCodeFromEmail(email: EmailRecord): { code: string; effectiveDate?: string } | null {
  const text = `${email.subject}\n${email.body}`;
  const codeMatch =
    text.match(/(?:neuer?\s*(?:tür)?code|new\s*(?:door\s*)?code)[^:\n]*?[:\s]+(\d{3,8}#?)/i) ??
    text.match(/\bcode\s*:\s*(\d{3,8}#?)/i);
  if (!codeMatch?.[1]) return null;

  const dateMatch = text.match(/\b(\d{2})\.(\d{2})\.(\d{4})\b/);
  const effectiveDate = dateMatch
    ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`
    : undefined;
  return { code: codeMatch[1], effectiveDate };
}

function extractBuildingDoorCodeFromKb(markdown: string): string | null {
  const match = markdown.match(/\*\*Code[^:*]*:\s*(\d{3,8}#?)\*\*/i) ?? markdown.match(/\bcode[^:\n]*:\s*(\d{3,8}#?)/i);
  return match?.[1] ?? null;
}

function normalizeCodeDigits(code: string): string {
  return code.replace(/#+$/g, '').trim();
}

function findRecentRouterReplacementJob(jobs: CleaningRepairJob[], unitId: string): CleaningRepairJob | undefined {
  return jobs
    .filter(
      (j) =>
        j.unitResourceId === unitId &&
        j.department === 'maintenance' &&
        j.status === 'finished' &&
        /router|wifi|wlan|fritz|vodafone/i.test(`${j.name} ${j.notes ?? ''}`)
    )
    .sort((a, b) => (b.finishedAt ?? b.scheduledDate ?? '').localeCompare(a.finishedAt ?? a.scheduledDate ?? ''))[0];
}

function detectBackupKeyboxConflicts(
  hierarchy: UnitHierarchy,
  linkedKb: KnowledgeRecord[]
): ConflictWarning[] {
  const unitNotes = hierarchy.unit.operationalInfo?.notes ?? '';
  const unitCode = extractBackupKeyboxCode(unitNotes);
  if (!unitCode) return [];

  const warnings: ConflictWarning[] = [];
  for (const kb of linkedKb) {
    const kbCode = extractBackupKeyboxCode(kb.latestRevision.bodyMarkdown);
    if (!kbCode) continue;
    if (normalizeCodeDigits(kbCode) === normalizeCodeDigits(unitCode)) continue;

    warnings.push(
      conflictWarningSchema.parse({
        id: `conflict-keybox-${hierarchy.unit.resourceId}-${kb.resourceId}`,
        topic: 'access',
        field: 'backupKeyboxCode',
        winnerSource: `units.json (${hierarchy.unit.resourceId}, updated ${hierarchy.unit.updatedAt})`,
        winnerValue: unitCode,
        supersededSource: `knowledge.json (${kb.resourceId}, created ${kb.latestRevision.createdAt})`,
        supersededValue: kbCode,
        severity: 'critical',
        summary: `Backup keybox code conflict for ${hierarchy.unit.profile.name}: units.json lists code ${unitCode} (updated ${hierarchy.unit.updatedAt}), superseding older KB article ${kb.resourceId} ("${kb.latestRevision.title}", ${kb.latestRevision.createdAt}) which still lists ${kbCode}.`
      })
    );
  }
  return warnings;
}

function detectWifiRouterConflicts(
  dataset: ArbioDataset,
  hierarchy: UnitHierarchy,
  linkedKb: KnowledgeRecord[]
): ConflictWarning[] {
  const unitWifi = hierarchy.unit.profile.wifiDetails;
  if (!unitWifi) return [];

  const routerEquipment = (hierarchy.unit.equipmentAndAmenities ?? []).find((item) =>
    /router/i.test(item.name)
  );
  const unitRouterLabel = [routerEquipment?.brand, routerEquipment?.model].filter(Boolean).join(' ').trim();
  const replacementJob = findRecentRouterReplacementJob(dataset.jobs, hierarchy.unit.resourceId);

  const warnings: ConflictWarning[] = [];
  for (const kb of linkedKb) {
    const isWifiArticle =
      kb.latestRevision.tags.includes('wifi') ||
      /\b(wlan|wi-?fi|internet|router)\b/i.test(kb.latestRevision.title);
    if (!isWifiArticle) continue;

    const kbSsid = extractWifiSsidFromMarkdown(kb.latestRevision.bodyMarkdown);
    const kbRouter = extractRouterFromMarkdown(kb.latestRevision.bodyMarkdown);
    if (!kbSsid && !kbRouter) continue;

    const ssidDiffers = kbSsid !== null && kbSsid !== unitWifi.ssid;
    const routerDiffers =
      kbRouter !== null &&
      unitRouterLabel.length > 0 &&
      !unitRouterLabel.toLowerCase().includes(kbRouter.toLowerCase()) &&
      !kbRouter.toLowerCase().includes(unitRouterLabel.toLowerCase());

    if (!ssidDiffers && !routerDiffers) continue;

    const winnerRouter = unitRouterLabel || unitWifi.instructions || 'Current router';
    const winnerValue = `${winnerRouter} / SSID ${unitWifi.ssid}`;
    const supersededValue = `${kbRouter ?? 'Legacy router'} / SSID ${kbSsid ?? 'unknown'}`;
    const winnerSource = replacementJob
      ? `units.json (${hierarchy.unit.resourceId}) + maintenance job #${replacementJob.jobId} (${replacementJob.scheduledDate ?? 'recent'})`
      : `units.json (${hierarchy.unit.resourceId}, updated ${hierarchy.unit.updatedAt})`;

    warnings.push(
      conflictWarningSchema.parse({
        id: `conflict-wifi-${hierarchy.unit.resourceId}-${kb.resourceId}`,
        topic: 'internet-tv',
        field: 'wifiAndRouter',
        winnerSource,
        winnerValue,
        supersededSource: `knowledge.json (${kb.resourceId}, created ${kb.latestRevision.createdAt})`,
        supersededValue,
        severity: 'warning',
        summary: `Stale internet/Wi-Fi KB detected for ${hierarchy.unit.profile.name}: KB ${kb.resourceId} (${kb.latestRevision.createdAt}) still references ${supersededValue}, superseded by ${winnerSource} (${winnerValue}).`
      })
    );
  }
  return warnings;
}

function detectDoorCodeEmailConflicts(
  hierarchy: UnitHierarchy,
  linkedKb: KnowledgeRecord[],
  matchingEmails: EmailRecord[]
): ConflictWarning[] {
  const buildingStepWithCode = (hierarchy.building.accessInfo?.checkInSteps ?? []).find(
    (s) => s.lock?.defaultCode
  );
  const buildingCode = buildingStepWithCode?.lock?.defaultCode ?? null;

  const doorCodeKb = linkedKb.find(
    (kb) =>
      kb.latestRevision.tags.includes('access') &&
      /door\s*code|building\s*door|türcode/i.test(`${kb.latestRevision.title}\n${kb.latestRevision.bodyMarkdown}`)
  );
  const kbCode = doorCodeKb ? extractBuildingDoorCodeFromKb(doorCodeKb.latestRevision.bodyMarkdown) : null;
  const baselineCode = kbCode ?? (buildingCode ? `${buildingCode}#` : null);
  if (!baselineCode) return [];

  const warnings: ConflictWarning[] = [];
  for (const email of matchingEmails) {
    if (email.read) continue;
    const extracted = extractDoorCodeFromEmail(email);
    if (!extracted) continue;
    if (normalizeCodeDigits(extracted.code) === normalizeCodeDigits(baselineCode)) continue;

    const supersededSources: string[] = [];
    if (buildingCode) supersededSources.push(`building record (${hierarchy.building.resourceId})`);
    if (doorCodeKb) supersededSources.push(`knowledge.json (${doorCodeKb.resourceId})`);

    const effSuffix = extracted.effectiveDate ? ` (effective ${extracted.effectiveDate})` : '';
    warnings.push(
      conflictWarningSchema.parse({
        id: `conflict-door-code-${hierarchy.unit.resourceId}-${email.id}`,
        topic: 'access',
        field: 'buildingDoorCode',
        winnerSource: `unread email (${email.id}, ${email.from.name}, ${email.receivedAt})`,
        winnerValue: `${extracted.code}${effSuffix}`,
        supersededSource: supersededSources.join(' & ') || `building record (${hierarchy.building.resourceId})`,
        supersededValue: baselineCode,
        severity: 'critical',
        summary: `Unread building-management email from ${email.from.name} announces new building door code ${extracted.code}${effSuffix}, superseding ${baselineCode} in ${supersededSources.join(' and ')}. Guests staying across the changeover risk lockout unless updated.`
      })
    );
  }
  return warnings;
}

function detectOutOfOrderEquipmentConflicts(hierarchy: UnitHierarchy): ConflictWarning[] {
  const equipment = hierarchy.unit.equipmentAndAmenities ?? [];
  const advertisedText = [
    hierarchy.unit.profile.headline ?? '',
    hierarchy.unit.profile.description ?? '',
    hierarchy.unit.profile.facilities?.laundry ?? '',
    hierarchy.unit.profile.facilities?.parking ?? '',
    hierarchy.unit.profile.facilities?.storage ?? ''
  ]
    .join(' ')
    .toLowerCase();

  const warnings: ConflictWarning[] = [];
  for (const item of equipment) {
    if (item.status === 'operational') continue;
    const itemNameLower = item.name.toLowerCase();
    const isAdvertised = advertisedText.includes(itemNameLower);
    if (!isAdvertised) continue;

    const advertisedSource =
      hierarchy.unit.profile.facilities?.laundry &&
      hierarchy.unit.profile.facilities.laundry.toLowerCase().includes(itemNameLower)
        ? hierarchy.unit.profile.facilities.laundry
        : hierarchy.unit.profile.description ?? item.name;

    warnings.push(
      conflictWarningSchema.parse({
        id: `conflict-equipment-${hierarchy.unit.resourceId}-${item.resourceId}`,
        topic: 'appliance',
        field: `equipment.${itemNameLower.replace(/[^a-z0-9]+/g, '_')}`,
        winnerSource: `units.json equipmentAndAmenities (${item.resourceId}, status: ${item.status})`,
        winnerValue: `${item.status}${item.statusNote ? ` — ${item.statusNote}` : ''}`,
        supersededSource: `units.json listing profile/facilities (${hierarchy.unit.resourceId})`,
        supersededValue: `Advertised as available: ${advertisedSource}`,
        severity: 'warning',
        summary: `${item.name} in ${hierarchy.unit.profile.name} is marked "${item.status}" (${item.statusNote ?? 'unavailable'}), contradicting the listing description/facilities which still advertise "${advertisedSource}".`
      })
    );
  }
  return warnings;
}

function detectUnreadOutageEmailConflicts(
  hierarchy: UnitHierarchy,
  matchingEmails: EmailRecord[]
): ConflictWarning[] {
  const warnings: ConflictWarning[] = [];
  for (const email of matchingEmails) {
    if (email.read) continue;
    const text = `${email.subject}\n${email.body}`;
    const isHeatingOrWaterOutage =
      /\b(umwälzpumpe|wartungsarbeiten|heizung|zentralheizung|outage|shutoff)\b/i.test(text) &&
      /\b(kein\s+warmwasser|keine\s+heizung|getauscht|no\s+hot\s+water|no\s+heating|abgestellt)\b/i.test(text);
    if (!isHeatingOrWaterOutage) continue;

    const timeWindowMatch = text.match(/(\d{2}\.\d{2}\.\d{4})[^.\n]*?(\d{2}:\d{2}\s*bis\s*(?:ca\.?\s*)?\d{2}:\d{2}\s*Uhr)/i);
    const windowSummary = timeWindowMatch
      ? `${timeWindowMatch[1]} ${timeWindowMatch[2]}`
      : 'scheduled maintenance window';

    warnings.push(
      conflictWarningSchema.parse({
        id: `conflict-outage-${hierarchy.unit.resourceId}-${email.id}`,
        topic: 'heating-hot-water',
        field: 'buildingHeatingAndHotWater',
        winnerSource: `unread email (${email.id}, ${email.from.name}, ${email.receivedAt})`,
        winnerValue: `Central heating pump swap / no heating or hot water (${windowSummary})`,
        supersededSource: `units.json & knowledge.json (${hierarchy.unit.resourceId} normal building central heating / FAQ)`,
        supersededValue: hierarchy.unit.profile.technical?.heating ?? 'Normal central heating & hot water',
        severity: 'critical',
        summary: `Unread operational email from ${email.from.name} ("${email.subject}") reports planned central heating circulation pump replacement in ${hierarchy.buildingName} (${windowSummary}) with NO heating and NO hot water — superseding normal operating state and standard "let water run" troubleshooting.`
      })
    );
  }
  return warnings;
}

/**
 * Detects all source conflicts for a single unit according to operational source precedence.
 */
export function detectUnitConflicts(
  dataset: ArbioDataset,
  unitId: string,
  _asOfIso?: string
): ConflictWarning[] {
  const hierarchy = resolveUnitHierarchyInDataset(dataset, unitId);
  if (!hierarchy) return [];

  const linkedKb = getLinkedKnowledgeForHierarchy(dataset, hierarchy);
  const matchingEmails = dataset.emails.filter((email) => doesEmailMatchUnit(email, hierarchy));

  return [
    ...detectUnreadOutageEmailConflicts(hierarchy, matchingEmails),
    ...detectDoorCodeEmailConflicts(hierarchy, linkedKb, matchingEmails),
    ...detectBackupKeyboxConflicts(hierarchy, linkedKb),
    ...detectWifiRouterConflicts(dataset, hierarchy, linkedKb),
    ...detectOutOfOrderEquipmentConflicts(hierarchy)
  ];
}

/**
 * Detects source conflicts across all units in the dataset.
 */
export function detectAllConflicts(dataset: ArbioDataset, asOfIso?: string): UnitConflictsEntry[] {
  const results: UnitConflictsEntry[] = [];
  for (const unit of dataset.units) {
    const conflicts = detectUnitConflicts(dataset, unit.resourceId, asOfIso);
    if (conflicts.length > 0) {
      results.push({ unitId: unit.resourceId, conflicts });
    }
  }
  return results;
}

/**
 * Returns the set of `knowledge.json` resourceIds explicitly superseded by detected conflicts.
 */
export function getSupersededKbIds(conflicts: ConflictWarning[]): Set<string> {
  const ids = new Set<string>();
  for (const conflict of conflicts) {
    const matches = conflict.supersededSource.matchAll(/\b(kne-[a-z0-9]+)\b/gi);
    for (const match of matches) {
      if (match[1]) ids.add(match[1]);
    }
  }
  return ids;
}
