import type { CoreConfig } from '../config/index.js';
import { isActiveReservation } from '../data/in-memory.js';
import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import type { ProposedCase } from '../domain/commands.js';
import { findReplacementUnits } from '../relocation/replacement.js';
import { addMinutes, iso, toLocal } from '../shared/time.js';

const CHANNEL: Readonly<Record<string, string>> = {
  airbnbOfficial: 'Airbnb',
  bookingcom: 'Booking.com',
  expedia: 'Expedia',
  homeaway: 'Vrbo',
  direct: 'direct',
};

/**
 * Overlapping PAID reservations on the same unit. Replaces Guest Experience's manual daily
 * check (HOW_WE_WORK §10.1: "it only counts cases where both guests have paid").
 */
export const detectDoubleBookings = (
  data: ArbioDataSource,
  now: Date,
  config: CoreConfig,
): readonly ProposedCase[] => {
  const horizon = addMinutes(now, config.detectors.doubleBookingLookaheadDays * 24 * 60);
  const out: ProposedCase[] = [];
  for (const unit of data.units()) {
    const resolved = data.resolveUnit(unit.resourceId);
    if (!resolved) continue;
    const tz = resolved.timeZone;
    const paid = data
      .reservationsForUnit(unit.resourceId)
      .filter((r) => isActiveReservation(r) && r.paymentState === 'paid')
      .filter((r) => {
        const t = data.reservationTimes(r);
        return t.checkOutAt.getTime() > now.getTime() && t.checkInAt.getTime() < horizon.getTime();
      });
    for (const [i, a] of paid.entries()) {
      for (const b of paid.slice(i + 1)) {
        const ta = data.reservationTimes(a);
        const tb = data.reservationTimes(b);
        if (!(ta.checkInAt < tb.checkOutAt && tb.checkInAt < ta.checkOutAt)) continue;
        const [earlier, later] =
          a.reservationCreatedAt <= b.reservationCreatedAt ? ([a, b] as const) : ([b, a] as const);
        const label = (r: ReservationRecord) =>
          `${r.resourceId} (${CHANNEL[r.channelName] ?? r.channelName}, ${r.arrivalDate} to ${r.departureDate})`;
        const laterTimes = data.reservationTimes(later);
        const candidates = findReplacementUnits(data, {
          reservationId: later.resourceId,
          from: laterTimes.checkInAt,
          to: laterTimes.checkOutAt,
        });
        const penaltyHours = config.detectors.cancelPenaltyHours;
        const warnings = [a, b].map((r) => {
          const deadline = addMinutes(data.reservationTimes(r).checkInAt, -penaltyHours * 60);
          const local = toLocal(deadline, tz);
          return {
            code: 'platform_cancellation_penalty',
            message: `Cancelling ${r.resourceId} (${CHANNEL[r.channelName] ?? r.channelName}) within ${penaltyHours} h of arrival is penalised by the platform: decide before ${local.date} ${local.time} (HOW_WE_WORK §10).`,
            dueAt: iso(deadline),
            ref: r.resourceId,
          };
        });
        const firstDeadline = warnings.map((w) => w.dueAt).sort()[0] ?? null;
        out.push({
          detector: 'double_booking',
          dedupeKey: `double_booking:${unit.resourceId}:${[a.resourceId, b.resourceId].sort().join(':')}`,
          title: `${resolved.name}: double booking ${label(earlier)} vs ${label(later)}`,
          category: 'double_booking',
          priority: 'high',
          scope: 'unit',
          unitIds: [unit.resourceId],
          buildingId: resolved.building.resourceId,
          propertyId: resolved.property.resourceId,
          affectedReservations: [earlier, later].map((r) => ({
            reservationId: r.resourceId,
            unitId: unit.resourceId,
            relation: 'double_booked' as const,
            language: r.guest.preferredLanguage,
          })),
          owningTeam: 'central_ops',
          // §10.4: hold the replacement before saying anything to the guest.
          guestVisibility: 'after_notice',
          isBuildingEmergency: false,
          subtickets: [
            {
              kind: 'fix_calendar',
              owningTeam: 'central_ops',
              description: `Two paid bookings overlap on ${resolved.name}: ${label(earlier)} and ${label(later)}. Fix the calendars on the channels.`,
            },
            {
              kind: 'find_replacement_unit',
              owningTeam: 'central_ops',
              description: `Hold a replacement for ${later.resourceId} (booked later, ${later.reservationCreatedAt}) before anyone tells the guest. Candidates: ${
                candidates.map((c) => `${c.name} (${c.tier.replaceAll('_', ' ')})`).join(', ') ||
                'none free'
              }.`,
            },
            {
              kind: 'contact_guest',
              owningTeam: 'guest_comm_de_at',
              description:
                'Once the replacement is held: one option, an honest apology, any downgrade said clearly, and ask whether the guest is happy to move. No answer is not a yes (HOW_WE_WORK §10.5–7).',
            },
            {
              kind: 'decide_compensation',
              owningTeam: 'guest_experience',
              description: 'Decide compensation for the guest who has to move (HOW_WE_WORK §10).',
              priority: 'medium',
              ...(firstDeadline ? { dueAt: firstDeadline } : {}),
            },
            {
              kind: 'move_cleaning',
              owningTeam: 'central_ops',
              description:
                'After the move: make sure the cleanings of both flats are right, block the empty flat and tell Property Management (HOW_WE_WORK §10.6).',
              priority: 'medium',
            },
          ],
          warnings,
          notes: [
            "Detector replaces Guest Experience's daily double-booking check (HOW_WE_WORK §10.1). Both bookings are paid.",
            `Suggested to move: ${later.resourceId} (booked later). Central Ops decides.`,
          ],
          waitingReason: 'replacement_unit',
          expectedResolutionAt: null,
        });
      }
    }
  }
  return out;
};
