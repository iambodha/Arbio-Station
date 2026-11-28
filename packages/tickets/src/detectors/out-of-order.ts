import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { ProposedCase, SubticketDraft } from '../domain/commands.js';
import type { Job } from '../jobs/job.js';
import { addMinutes } from '../shared/time.js';

const firstWord = (name: string) => name.toLowerCase().split(' ')[0] ?? name.toLowerCase();

/** Equipment marked out_of_order in a unit with a current or upcoming guest. */
export const detectOutOfOrderEquipment = (input: {
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly now: Date;
  readonly config: CoreConfig;
}): readonly ProposedCase[] => {
  const { data, jobs, now, config } = input;
  const out: ProposedCase[] = [];
  const until = addMinutes(now, config.detectors.outOfOrderLookaheadHours * 60);
  for (const unit of data.units()) {
    const resolved = data.resolveUnit(unit.resourceId);
    if (!resolved) continue;
    for (const item of unit.equipmentAndAmenities) {
      if (item.status !== 'out_of_order') continue;
      const stays = data.activeAndUpcoming({ unitId: unit.resourceId }, now, until);
      if (stays.length === 0) continue;
      const word = firstWord(item.name);
      const repair = jobs.find(
        (j) =>
          j.unitId === unit.resourceId &&
          j.type === 'repair' &&
          j.status === 'not_started' &&
          j.name.toLowerCase().includes(word),
      );
      const promised = stays.filter((s) =>
        data
          .conversationsForReservation(s.reservation.resourceId)
          .some((c) =>
            c.messages.some(
              (m) => m.isAutomation && m.body.toLowerCase().includes(item.name.toLowerCase()),
            ),
          ),
      );
      const subtickets: SubticketDraft[] = [
        ...stays.map(
          (s): SubticketDraft => ({
            kind: 'contact_guest',
            owningTeam: 'guest_comm_de_at',
            description: `Tell the guest of ${s.reservation.resourceId} (${s.relation === 'arriving' ? 'before arrival' : 'now'}) that the ${item.name.toLowerCase()} is out of order and offer an alternative.`,
          }),
        ),
        {
          kind: 'repair',
          owningTeam: resolved.region.propertyManagementTeam,
          description: `Chase the repair of the ${item.name.toLowerCase()}: ${item.statusNote ?? 'no status note'}${repair ? ` (job ${repair.jobId})` : ''}.`,
          ...(repair ? { jobId: repair.jobId } : {}),
          priority: 'medium',
        },
      ];
      if (promised.length > 0) {
        subtickets.push({
          kind: 'update_guest_info',
          owningTeam: 'guest_comm_de_at',
          description: `Automatic replies told guests there is a working ${item.name.toLowerCase()}. Fix the unit data / knowledge the replies use.`,
          priority: 'medium',
        });
      }
      out.push({
        detector: 'equipment_out_of_order',
        dedupeKey: `out_of_order:${item.resourceId}:${stays.map((s) => s.reservation.resourceId).join(':')}`,
        title: `${resolved.name}: ${item.name} out of order with guests ${stays.some((s) => s.relation === 'in_stay') ? 'in the flat' : 'arriving'}`,
        category: 'equipment',
        priority: promised.length > 0 ? 'high' : 'medium',
        scope: 'unit',
        unitIds: [unit.resourceId],
        buildingId: resolved.building.resourceId,
        propertyId: resolved.property.resourceId,
        affectedReservations: stays.map((s) => ({
          reservationId: s.reservation.resourceId,
          unitId: unit.resourceId,
          relation: s.relation,
          language: s.reservation.guest.preferredLanguage,
        })),
        owningTeam: 'guest_comm_de_at',
        guestVisibility: 'after_notice',
        isBuildingEmergency: false,
        subtickets,
        warnings: [],
        notes: [
          `units.json ${unit.resourceId} ${item.resourceId}: status out_of_order, "${item.statusNote ?? ''}".`,
          ...promised.map(
            (s) =>
              `Automatic reply told ${s.reservation.resourceId} the ${item.name.toLowerCase()} works: the reply is wrong.`,
          ),
        ],
        waitingReason: repair ? 'spare_part' : null,
        expectedResolutionAt: null,
      });
    }
  }
  return out;
};
