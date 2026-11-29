import { findReservation, raw } from './data';
import { resolveUnit } from './resolveUnit';
import { lifecycleOf, nightOf } from './legacyStay';
import { now } from '../../domain/clock';
import { GuestStayViewSchema, LocaleSchema } from '../../domain/types';
import type { GuestStayView } from '../../domain/types';

const STATUSES = ['operational', 'out_of_order', 'maintenance', 'not_available', 'to_be_replaced'] as const;
const CHANNELS: Record<string, string> = { bookingcom: 'Booking.com', airbnbOfficial: 'Airbnb', homeaway: 'Vrbo', expedia: 'Expedia', direct: 'Arbio (direct)' };
const LAYER_ORDER = { property: 0, building: 1, unit: 2 } as const;

/**
 * Security boundary (legacy test helper): every field is picked explicitly (no spreads of raw objects),
 * and the result is parsed through the zod schema, which strips anything unknown.
 */
export function toGuestView(reservationId: string, opts: { unlockBackupKey?: boolean } = {}): GuestStayView | null {
  const r = findReservation(reservationId);
  if (!r) return null;
  const ru = resolveUnit(r.unitResourceId);
  const at = now();
  const hr = ru.houseRules;
  const lang = LocaleSchema.safeParse(r.guest.preferredLanguage);
  const garbage = [hr?.garbageDisposal?.collectionSchedule, hr?.garbageDisposal?.wasteSeparationInfo].filter(Boolean).join(' ');

  const steps = [...ru.checkInSteps]
    .filter(s => opts.unlockBackupKey || !s.accessMethods.some(m => m.type === 'key_box'))
    .sort((a, b) => LAYER_ORDER[a.layer] - LAYER_ORDER[b.layer] || a.order - b.order)
    .map(s => ({
      id: s.resourceId, order: s.order, name: s.name, layer: s.layer,
      instructions: [s.description, ...s.accessMethods.map(m => m.instructions)].filter((x): x is string => !!x),
      lockId: s.lock?.smartLockResourceId ?? null,
    }));

  const lockName = new Map(raw.smartLocks.devices.map(d => [d.resourceId, d.name]));
  const accessCodes = raw.smartLocks.accessCodes
    .filter(c => c.reservationResourceId === r.resourceId)
    .map(c => ({
      code: c.code, lockId: c.smartLockResourceId, accessPoint: lockName.get(c.smartLockResourceId) ?? '',
      validFrom: c.validFrom, validUntil: c.validUntil, status: c.status,
    }));

  const linked = new Set([ru.unit.resourceId, ru.property.resourceId, ru.city.resourceId]);
  const guideTips = raw.knowledge
    .filter(k => k.status === 'published' && k.aiEligible && k.latestRevision.tags.includes('guest-faq')
      && k.links.some(l => linked.has(l.resourceId)))
    .map(k => ({ id: k.resourceId, title: k.latestRevision.title, bodyMarkdown: k.latestRevision.bodyMarkdown }));

  const view = {
    reservationId: r.resourceId,
    unitId: ru.unit.resourceId,
    guestFirstName: r.guest.firstName,
    locale: lang.success ? lang.data : 'en',
    unitName: ru.unit.profile?.name ?? '',
    floor: ru.unit.profile?.floor ?? null,
    city: ru.city.city ?? '',
    timeZone: ru.timeZone,
    arrival: r.arrivalDate, departure: r.departureDate,
    checkInTime: r.checkInTime, checkOutTime: r.checkOutTime,
    guests: {
      adults: r.guest.composition.adults, children: r.guest.composition.children,
      infants: r.guest.composition.infants, pets: r.guest.composition.pets,
    },
    channel: CHANNELS[r.channelName] ?? r.channelName,
    lifecycle: lifecycleOf(r, at),
    night: nightOf(r, at, ru.timeZone),
    wifi: ru.wifi && { ssid: ru.wifi.ssid, password: ru.wifi.password, routerLocation: ru.wifi.routerLocation },
    technical: { heating: ru.technical.heating, boiler: ru.technical.boiler, water: ru.technical.water, electrical: ru.technical.electrical },
    amenities: ru.amenities.filter(a => !a.suppressed).map(a => ({
      id: a.resourceId, name: a.name, location: a.location,
      status: (STATUSES as readonly string[]).includes(a.status) ? a.status : 'not_available',
      statusNote: a.statusNote,
    })),
    houseRules: {
      checkOutInstructions: (hr?.checkOutInstructions ?? []).map(i => ({ name: i.name, description: i.description })),
      garbage: garbage || null, quietHours: null, smoking: null, pets: null, parties: null, // not present in the data pack
    },
    checkInSteps: steps,
    accessCodes,
    guideTips,
  };
  return GuestStayViewSchema.parse(view);
}
