import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { ProposedCase } from '../domain/commands.js';
import { addMinutes, iso, toLocal } from '../shared/time.js';

const BACKUP_CODE = /(?:keybox|key box)[^.\n]*?code (\d{4})/i;

export interface BackupCodeConflict {
  readonly codes: readonly { readonly code: string; readonly source: string }[];
}

/**
 * Every backup key box code the pack states for a unit, with where it says so (unit notes,
 * knowledge entries). Callers never log or store the codes; they compare them or hand one to
 * the verified guest at response time.
 */
export const backupKeyBoxCodes = (
  unitId: string,
  data: ArbioDataSource,
): readonly { readonly code: string; readonly source: string }[] => {
  const codes: { code: string; source: string }[] = [];
  const notes = data.unit(unitId)?.operationalInfo?.notes ?? '';
  const fromNotes = BACKUP_CODE.exec(notes)?.[1];
  if (fromNotes)
    codes.push({ code: fromNotes, source: `units.json ${unitId} operationalInfo.notes` });
  for (const k of data.knowledgeLinkedTo(unitId)) {
    const found = BACKUP_CODE.exec(k.latestRevision.bodyMarkdown)?.[1];
    if (found) codes.push({ code: found, source: `knowledge ${k.resourceId}` });
  }
  return codes;
};

/**
 * Finds disagreeing backup key box codes between the unit notes and knowledge entries.
 * The pack is messy on purpose: Studio 11's unit notes and knowledge kne-c0ef2ad3446e differ.
 */
export const findBackupCodeConflict = (
  unitId: string,
  data: ArbioDataSource,
): BackupCodeConflict | null => {
  const codes = backupKeyBoxCodes(unitId, data);
  return new Set(codes.map((c) => c.code)).size > 1 ? { codes } : null;
};

/** vendor_b smart lock with a low battery and a guest arriving within 24 h → proactive case. */
export const detectLowLockBatteries = (
  data: ArbioDataSource,
  now: Date,
  config: CoreConfig,
): readonly ProposedCase[] => {
  const out: ProposedCase[] = [];
  const threshold = config.detectors.lockBatteryThresholdPercent;
  const until = addMinutes(now, config.detectors.lockBatteryArrivalWithinHours * 60);
  for (const device of data.smartLocks()) {
    if (
      device.provider !== 'vendor_b' ||
      device.batteryLevel === null ||
      device.batteryLevel > threshold
    )
      continue;
    for (const unitId of data.unitIdsForLock(device.resourceId)) {
      const resolved = data.resolveUnit(unitId);
      if (!resolved) continue;
      const arrival = data
        .activeAndUpcoming({ unitId }, now, until)
        .find((s) => s.relation === 'arriving');
      if (!arrival) continue;
      const tz = resolved.timeZone;
      const checkIn = toLocal(arrival.times.checkInAt, tz);
      const conflict = findBackupCodeConflict(unitId, data);
      const notes = [
        `Lock "${device.name}" (${device.externalId}) battery at ${device.batteryLevel}% (last seen ${device.lastSeenAt}). Keypads lose the lock when the battery is low and blink red.`,
      ];
      if (conflict) {
        notes.push(
          // Codes are access secrets: name the sources, never the values (SECURITY.md).
          `Sources disagree on the backup key box code: ${conflict.codes
            .map((c) => c.source)
            .join(' vs ')}. Check on site before giving a code to a guest.`,
        );
      }
      out.push({
        detector: 'lock_battery_low',
        dedupeKey: `lock_battery_low:${device.resourceId}:${arrival.reservation.resourceId}`,
        title: `${resolved.name}: smart lock battery ${device.batteryLevel}% before arrival ${checkIn.date} ${checkIn.time}`,
        category: 'access',
        priority: 'high',
        scope: 'unit',
        unitIds: [unitId],
        buildingId: resolved.building.resourceId,
        propertyId: resolved.property.resourceId,
        affectedReservations: [
          {
            reservationId: arrival.reservation.resourceId,
            unitId,
            relation: 'arriving',
            language: arrival.reservation.guest.preferredLanguage,
          },
        ],
        owningTeam: resolved.region.propertyManagementTeam,
        guestVisibility: 'after_notice',
        isBuildingEmergency: false,
        subtickets: [
          {
            kind: 'replace_lock_battery',
            owningTeam: resolved.region.propertyManagementTeam,
            description: `Replace the batteries of "${device.name}" before ${checkIn.time} check-in (in the lock on the door, not the keypad). Then test the guest's code.`,
            priority: 'high',
            dueAt: iso(arrival.times.checkInAt),
          },
        ],
        warnings: conflict
          ? [
              {
                code: 'conflicting_backup_codes',
                message: 'Backup key box code differs between unit notes and knowledge.',
                dueAt: iso(arrival.times.checkInAt),
                ref: unitId,
              },
            ]
          : [],
        notes,
        waitingReason: null,
        expectedResolutionAt: null,
      });
    }
  }
  return out;
};
