import type {
  GuestAccess,
  GuestGuide,
  GuestStay,
  GuideEntry,
  ReservationSummary,
} from '@arbio-station/api-client/contracts';
import {
  isActiveReservation,
  type PmsAdapter,
  packSecretsOf,
  type ReservationChange,
  redactText,
} from '@arbio-station/tickets';

/**
 * Guest-scoped views built from the PMS adapter with explicit ALLOWLISTS: each field is picked
 * by name, never spread from a PMS record. Not included, ever: operational notes, owner and
 * building-management contacts, staff names, other reservations, prices, guest contact
 * details, and access codes (those only through GET /guest/access). Free text that ends up in
 * a view (check-in steps, house rules, guide entries) has every pack secret replaced.
 */

type Reservation = NonNullable<ReturnType<PmsAdapter['reservation']>>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Text for a guest: every pack secret (codes, Wi-Fi passwords) and announced code removed. */
const forGuest = (data: PmsAdapter, text: string, keep: readonly string[] = []): string => {
  let out = text;
  for (const secret of packSecretsOf(data)) {
    if (keep.includes(secret)) continue;
    out = out.split(secret).join('[code]');
  }
  return redactText(out).trim();
};

export const stayStatus = (
  data: PmsAdapter,
  r: Reservation,
  now: Date,
): 'upcoming' | 'in_house' | 'departed' | 'cancelled' => {
  if (!isActiveReservation(r)) return 'cancelled';
  const { checkInAt, checkOutAt } = data.reservationTimes(r);
  if (now.getTime() < checkInAt.getTime()) return 'upcoming';
  if (now.getTime() < checkOutAt.getTime()) return 'in_house';
  return 'departed';
};

/** Inside the stay: from the arrival day (00:00) until check-out + 24 h. */
const inStayWindow = (data: PmsAdapter, r: Reservation, now: Date): boolean => {
  const { checkInAt, checkOutAt } = data.reservationTimes(r);
  const arrivalDay = new Date(checkInAt.getTime() - DAY_MS);
  return now.getTime() >= arrivalDay.getTime() && now.getTime() <= checkOutAt.getTime() + DAY_MS;
};

const stringsOf = (value: unknown): string[] => {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (Array.isArray(value)) {
    return value.flatMap((v) => {
      if (v && typeof v === 'object' && 'name' in v && 'description' in v) {
        const { name, description } = v as { name: unknown; description: unknown };
        return typeof name === 'string' && typeof description === 'string'
          ? [`${name}: ${description}`]
          : stringsOf(description);
      }
      return stringsOf(v);
    });
  }
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsOf);
  return [];
};

const HOUSE_RULE_KEYS = [
  'checkOutInstructions',
  'garbageDisposal',
  'fireSafetyInstructions',
  'firstAidInstructions',
  'serviceRestrictions',
] as const;

const amenityStatus = (s: string): 'ok' | 'out_of_order' | 'unknown' =>
  s === 'operational' ? 'ok' : s === 'unknown' ? 'unknown' : 'out_of_order';

/** GET /guest/stay. */
export const guestStayOf = (
  data: PmsAdapter,
  reservationId: string,
  now: Date,
  /** Approved changes (late check-out, early check-in, extension) recorded on tickets. */
  changes: readonly ReservationChange[] = [],
): GuestStay | null => {
  const base = data.reservation(reservationId);
  if (!base) return null;
  const r = withChanges(base, changes);
  const unit = data.resolveUnit(r.unitResourceId);
  if (!unit) return null;
  const status = stayStatus(data, r, now);
  const wifi = (unit.unit.profile as { wifiDetails?: { ssid?: unknown; password?: unknown } })
    .wifiDetails;
  const showWifi =
    status !== 'cancelled' &&
    inStayWindow(data, r, now) &&
    typeof wifi?.ssid === 'string' &&
    typeof wifi.password === 'string';
  const floor = (unit.unit.profile as { floor?: unknown }).floor;
  const address = [unit.building, unit.property]
    .map((l) => l.profile?.address?.fullAddress)
    .find((a): a is string => typeof a === 'string' && a.length > 0);
  const nights = Math.max(
    0,
    Math.round((Date.parse(r.departureDate) - Date.parse(r.arrivalDate)) / DAY_MS),
  );
  const houseRules = unit.houseRules as Record<string, unknown>;
  return {
    reservationId: r.resourceId,
    guest: {
      firstName: r.guest.firstName,
      language: r.guest.preferredLanguage,
      guests: r.guest.composition.numberOfGuests,
    },
    stay: {
      checkIn: r.arrivalDate,
      checkOut: r.departureDate,
      checkInTime: r.checkInTime ?? unit.checkInTime,
      checkOutTime: r.checkOutTime ?? unit.checkOutTime,
      nights,
      status: status === 'cancelled' ? 'departed' : status,
    },
    unit: {
      unitId: unit.unit.resourceId,
      name: unit.name,
      address: address ?? null,
      city: unit.cityName,
      timeZone: unit.timeZone,
      floor: typeof floor === 'number' || typeof floor === 'string' ? String(floor) : null,
      wifi: showWifi ? { ssid: String(wifi?.ssid), password: String(wifi?.password) } : null,
      checkInSteps: unit.checkInSteps.map((s) => {
        const how = s.accessMethods
          .map((m) => m.instructions)
          .filter((i): i is string => typeof i === 'string' && i.length > 0);
        return forGuest(data, [s.name, ...how].join(': '));
      }),
      houseRules: HOUSE_RULE_KEYS.flatMap((k) => stringsOf(houseRules[k])).map((t) =>
        forGuest(data, t),
      ),
      amenities: unit.unit.equipmentAndAmenities.map((e) => ({
        name: e.name,
        status: amenityStatus(e.status),
      })),
    },
    // Only the public emergency number: the pack has no published Arbio guest line.
    contacts: [{ label: 'Emergency (police, fire, ambulance)', phone: '112' }],
  };
};

/**
 * The reservation as the guest now has it: approved late check-outs, early check-ins and
 * extensions applied in order (the API's PMS copy may not know about them yet).
 */
const withChanges = (r: Reservation, changes: readonly ReservationChange[]): Reservation => {
  let out = r;
  for (const c of changes) {
    if (c.reservationId !== r.resourceId) continue;
    if (c.kind === 'late_checkout') out = { ...out, checkOutTime: c.newCheckOutTime };
    if (c.kind === 'early_checkin') out = { ...out, checkInTime: c.newCheckInTime };
    if (c.kind === 'extension' && c.newDepartureDate > out.departureDate) {
      out = { ...out, departureDate: c.newDepartureDate };
    }
  }
  return out;
};

/** GET /guest/access: the guest's own active smart-lock codes, only inside their window. */
export const guestAccessOf = (data: PmsAdapter, reservationId: string, now: Date): GuestAccess => {
  const r = data.reservation(reservationId);
  if (!r || !isActiveReservation(r)) return { codes: [] };
  const t = now.getTime();
  return {
    codes: data
      .accessCodesForReservation(reservationId)
      .filter(
        (c) =>
          c.reservationResourceId === reservationId &&
          c.status === 'active' &&
          Date.parse(c.validFrom) <= t &&
          t <= Date.parse(c.validUntil),
      )
      .map((c) => ({
        kind: 'smart_lock_code' as const,
        label: data.smartLock(c.smartLockResourceId)?.name ?? 'Door',
        code: c.code,
        validFrom: new Date(c.validFrom).toISOString(),
        validUntil: new Date(c.validUntil).toISOString(),
      })),
  };
};

const CATEGORY_BY_TAG: readonly [string, GuideEntry['category']][] = [
  ['access', 'arrival'],
  ['arrival', 'arrival'],
  ['house-rules', 'house_rules'],
  ['house-manual', 'apartment'],
  ['unit-info', 'apartment'],
  ['wifi', 'technical'],
  ['technical', 'technical'],
  ['heating', 'technical'],
  ['parking', 'facilities'],
  ['local', 'local'],
  ['departure', 'departure'],
];

/** GET /guest/guide: published, AI-eligible guest FAQ entries of the unit, building, property, city. */
export const guestGuideOf = (data: PmsAdapter, reservationId: string): GuestGuide => {
  const r = data.reservation(reservationId);
  if (!r) return { entries: [] };
  const language = r.guest.preferredLanguage.slice(0, 2).toLowerCase();
  const entries: GuideEntry[] = data
    .knowledgeForUnit(r.unitResourceId)
    .filter((k) => {
      const tags = k.latestRevision.tags;
      return (
        k.status === 'published' &&
        k.aiEligible &&
        tags.includes('guest-faq') &&
        !tags.includes('internal') &&
        !tags.includes('owner')
      );
    })
    .map((k) => {
      const tags = k.latestRevision.tags;
      const lang = ['de', 'en', 'it', 'fr'].find((l) => tags.includes(l)) ?? 'en';
      return {
        id: k.resourceId,
        category: CATEGORY_BY_TAG.find(([tag]) => tags.includes(tag))?.[1] ?? 'other',
        title: forGuest(data, k.latestRevision.title),
        body: forGuest(data, k.latestRevision.bodyMarkdown),
        language: lang,
      };
    })
    // The guest's language first, then the rest.
    .sort((a, b) => Number(b.language === language) - Number(a.language === language));
  const unit = data.resolveUnit(r.unitResourceId);
  const facilities = (unit?.unit.profile.facilities ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(facilities)) {
    if (typeof value !== 'string' || value.trim() === '') continue;
    entries.push({
      id: `facility:${key}`,
      category: 'facilities',
      title: key.charAt(0).toUpperCase() + key.slice(1),
      body: forGuest(data, value),
      language: 'en',
    });
  }
  return { entries };
};

/** GET /reservations row (staff): no contact details, no prices. */
export const reservationSummaryOf = (
  data: PmsAdapter,
  r: Reservation,
  now: Date,
): ReservationSummary => {
  const unit = data.resolveUnit(r.unitResourceId);
  const ref = (r as { channelReservationId?: unknown }).channelReservationId;
  return {
    reservationId: r.resourceId,
    bookingRef: typeof ref === 'string' && ref.length > 0 ? ref : null,
    guestName: r.guest.fullName,
    guestLanguage: r.guest.preferredLanguage,
    unitId: r.unitResourceId,
    unitName: unit?.name ?? r.listingName,
    buildingId: data.buildingIdOf(r.unitResourceId) ?? null,
    checkIn: r.arrivalDate,
    checkOut: r.departureDate,
    status: stayStatus(data, r, now),
  };
};
