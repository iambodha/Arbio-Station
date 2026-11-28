import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { ProposedCase } from '../domain/commands.js';
import type { Job } from '../jobs/job.js';
import { addDays, toLocal, weekdayOfDate } from '../shared/time.js';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * Cleaning jobs assigned to a cleaner on a day they do not work (people.json availability,
 * encoded in config.cleaners). Internal: no guest sees these.
 */
export const detectCleanerDayOff = (input: {
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly now: Date;
  readonly config: CoreConfig;
}): readonly ProposedCase[] => {
  const { data, jobs, now, config } = input;
  const out: ProposedCase[] = [];
  for (const job of jobs) {
    if (job.department !== 'housekeeping' || job.status !== 'not_started' || !job.scheduledDate)
      continue;
    const resolved = data.resolveUnit(job.unitId);
    if (!resolved) continue;
    const today = toLocal(now, resolved.timeZone).date;
    if (
      job.scheduledDate < today ||
      job.scheduledDate > addDays(today, config.detectors.cleanerDayOffLookaheadDays)
    ) {
      continue;
    }
    const weekday = weekdayOfDate(job.scheduledDate);
    for (const name of job.assignees) {
      const rule = config.cleaners.find((c) => c.name === name);
      if (!rule || rule.days.includes(weekday)) continue;
      const soon = job.scheduledDate <= addDays(today, 1);
      out.push({
        detector: 'cleaner_day_off',
        dedupeKey: `cleaner_day_off:${job.jobId}:${name}`,
        title: `${resolved.name}: ${job.name} on ${DAY_NAMES[weekday - 1]} ${job.scheduledDate} is assigned to ${name}, who does not work that day`,
        category: 'cleaning',
        priority: soon ? 'high' : 'medium',
        scope: 'unit',
        unitIds: [job.unitId],
        buildingId: resolved.building.resourceId,
        propertyId: resolved.property.resourceId,
        affectedReservations: [],
        owningTeam: resolved.region.propertyManagementTeam,
        guestVisibility: 'after_notice',
        isBuildingEmergency: false,
        subtickets: [
          {
            kind: 'reassign_cleaner',
            owningTeam: resolved.region.propertyManagementTeam,
            description: `Ask ${rule.partner} to reassign job ${job.jobId} (${job.scheduledDate} ${job.scheduledTime ?? ''}): ${name} works ${rule.source.toLowerCase()}.`,
            jobId: job.jobId,
            externalParty: { kind: 'cleaning_partner', name: rule.partner },
          },
        ],
        warnings: [],
        notes: [`people.json availability for ${name}: "${rule.source}".`],
        waitingReason: null,
        expectedResolutionAt: null,
      });
    }
  }
  return out;
};
