import {
  type GuestStay,
  GuestStaySchema,
  LanguageTagSchema,
  LocalTimeSchema,
  type RequestContext,
} from '@arbio-station/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { placeholderPattern } from '../db/access-secrets.js';
import type { Db } from '../db/client.js';
import { guests, properties, reservations, tenants, units } from '../db/evidence-schema.js';
import { GuestError } from './errors.js';
import { requireGuestScope } from './session.js';

/**
 * The guest's own stay, read from the W1 evidence tables (never the data pack, never another
 * reservation) and projected to the guest-safe GuestStay. Codes never appear: the importer already
 * replaced every secret by a vault placeholder, and placeholders are removed here as well.
 */

type ReservationRow = typeof reservations.$inferSelect;
type UnitRow = typeof units.$inferSelect;
type PropertyRow = typeof properties.$inferSelect;

export interface StayFacts {
  readonly tenantId: string;
  readonly defaultLanguage: string | null;
  readonly reservation: ReservationRow;
  readonly unit: UnitRow;
  readonly property: PropertyRow | null;
  readonly building: PropertyRow | null;
  readonly city: PropertyRow | null;
  readonly guestFirstName: string | null;
  readonly guestLanguage: string | null;
}

/** Loads the stay of the context's own reservation (404 if the evidence layer has no such row). */
export const loadStayFacts = async (db: Db, ctx: RequestContext): Promise<StayFacts> => {
  const actor = requireGuestScope(ctx, 'guest:stay:read');
  const t = ctx.tenantId;
  const [r] = await db
    .select()
    .from(reservations)
    .where(and(eq(reservations.tenantId, t), eq(reservations.id, actor.reservationId)))
    .limit(1);
  if (!r) throw new GuestError('not_found', 404, 'Stay not found');
  const [u] = await db
    .select()
    .from(units)
    .where(and(eq(units.tenantId, t), eq(units.id, r.unitId)))
    .limit(1);
  if (!u) throw new GuestError('not_found', 404, 'Stay not found');
  const nodes = await db
    .select()
    .from(properties)
    .where(
      and(
        eq(properties.tenantId, t),
        inArray(properties.id, [u.propertyId, u.buildingId, u.cityId]),
      ),
    );
  const node = (id: string) => nodes.find((n) => n.id === id) ?? null;
  const [g] = r.guestId
    ? await db
        .select({ firstName: guests.firstName, language: guests.preferredLanguage })
        .from(guests)
        .where(and(eq(guests.tenantId, t), eq(guests.id, r.guestId)))
        .limit(1)
    : [];
  const [tenant] = await db
    .select({ language: tenants.defaultLanguage })
    .from(tenants)
    .where(eq(tenants.id, t))
    .limit(1);
  return {
    tenantId: t,
    defaultLanguage: tenant?.language ?? null,
    reservation: r,
    unit: u,
    property: node(u.propertyId),
    building: u.buildingId === u.propertyId ? null : node(u.buildingId),
    city: node(u.cityId),
    guestFirstName: g?.firstName ?? null,
    guestLanguage: g?.language ?? null,
  };
};

/** YYYY-MM-DD of an instant in a time zone. */
export const localDate = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);

export const stageOf = (r: ReservationRow, now: Date): GuestStay['stage'] => {
  const today = localDate(now, r.timeZone);
  if (today < r.arrivalDate) return 'pre_arrival';
  if (today > r.departureDate) return 'post_stay';
  if (today === r.departureDate) return now < r.checkOutAt ? 'departure_day' : 'post_stay';
  if (today === r.arrivalDate) return 'arrival_day';
  return 'in_stay';
};

/** From the arrival day (00:00 local) until check-out: codes and wifi are only shared here. */
export const insideBookingWindow = (r: ReservationRow, now: Date): boolean =>
  r.lifecycleState !== 'cancelled' &&
  localDate(now, r.timeZone) >= r.arrivalDate &&
  now.getTime() < r.checkOutAt.getTime();

// ----------------------------------------------------------------------------------------------
// Guest-safe text from pack records
// ----------------------------------------------------------------------------------------------

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec => (v !== null && typeof v === 'object' ? (v as Rec) : {});
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;

const CODE_ELSEWHERE = '[code shared separately]';

/** Removes vault placeholders and caps the length. */
export const guestText = (text: string, max: number): string => {
  const clean = text.replace(placeholderPattern(), CODE_ELSEWHERE).trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

interface Step {
  readonly order: number;
  readonly title: string;
  readonly instructions: string;
  readonly lockType: string | null;
  readonly storageType: string | null;
  readonly classification: string | null;
  /** Smart-lock resource id of the step's lock (labels released codes). */
  readonly lockId: string | null;
}

const stepsOf = (records: readonly unknown[]): Step[] =>
  records.flatMap((raw) => {
    const s = asRec(raw);
    const lock = asRec(s.lock);
    if (lock.isVisible === false) return [];
    const title = str(s.name);
    if (!title) return [];
    const methods = asArr(s.accessMethods)
      .map((m) => str(asRec(m).instructions))
      .filter((m): m is string => m !== null);
    const text = [str(s.description), ...methods].filter((t): t is string => t !== null);
    return [
      {
        order: typeof s.order === 'number' ? s.order : 0,
        title,
        instructions: text.join('\n'),
        lockType: str(lock.type),
        storageType: str(lock.storageType),
        classification: str(lock.classification),
        lockId: str(lock.smartLockResourceId),
      },
    ];
  });

/** Check-in steps of the whole chain (property → building → unit), in their pack order. */
export const checkInStepsOf = (f: StayFacts): Step[] =>
  [f.property, f.building]
    .flatMap((n) => (n ? stepsOf(n.accessSteps) : []))
    .concat(stepsOf(f.unit.accessSteps))
    .sort((a, b) => a.order - b.order);

export const hasBackupKeyBox = (f: StayFacts): boolean =>
  checkInStepsOf(f).some((s) => s.classification === 'backup' || s.storageType === 'keybox');

const accessMethodOf = (steps: readonly Step[]): GuestStay['access']['method'] => {
  const primary = steps.filter((s) => s.classification !== 'backup').at(-1);
  if (!primary) return 'other';
  if (primary.lockType === 'smart_lock') return 'smart_lock';
  if (primary.storageType === 'keybox' || primary.lockType === 'key_box') return 'key_box';
  return 'other';
};

const namedTexts = (v: unknown, fallbackTitle: string) =>
  asArr(v).flatMap((item) => {
    const r = asRec(item);
    const text = str(r.description);
    return text
      ? [{ title: guestText(str(r.name) ?? fallbackTitle, 200), text: guestText(text, 2000) }]
      : [];
  });

const houseRulesOf = (f: StayFacts): GuestStay['houseRules'] =>
  [f.property, f.building].flatMap((node) => {
    if (!node) return [];
    const rules = asRec(node.houseRules);
    const waste = asRec(rules.garbageDisposal);
    const wasteText = [
      str(waste.wasteSeparationInfo),
      str(waste.collectionSchedule),
      ...asArr(waste.trashLocationInstructions).map((t) => {
        const r = asRec(t);
        const d = str(r.description);
        return d ? `${str(r.name) ?? 'Bins'}: ${d}` : null;
      }),
    ].filter((t): t is string => t !== null);
    return [
      ...namedTexts(rules.checkOutInstructions, 'Check-out'),
      ...(wasteText.length > 0
        ? [{ title: 'Waste and recycling', text: guestText(wasteText.join('\n'), 2000) }]
        : []),
      ...namedTexts(rules.fireSafetyInstructions, 'Fire safety'),
      ...namedTexts(rules.firstAidInstructions, 'First aid'),
    ];
  });

const EMERGENCY_112 = new Set(['DE', 'AT', 'IT', 'FR', 'ES', 'NL', 'BE', 'PT', 'CH']);

export interface StayExtras {
  readonly wifiPassword: string | null;
  readonly guide: GuestStay['guide'];
  readonly reservationHasCode: boolean;
  readonly backupCodeAvailable: boolean;
}

/** GuestStay from the facts. Validated against the contract before it leaves the module. */
export const guestStayOf = (f: StayFacts, now: Date, extras: StayExtras): GuestStay => {
  const r = f.reservation;
  const stage = stageOf(r, now);
  const steps = checkInStepsOf(f);
  const during = ['arrival_day', 'in_stay', 'departure_day'].includes(stage);
  const language =
    [r.language, f.guestLanguage, f.defaultLanguage, 'en']
      .map((l) => LanguageTagSchema.safeParse(l?.toLowerCase()).data)
      .find((l) => l !== undefined) ?? 'en';
  const time = (t: string, fallback: string) => LocalTimeSchema.safeParse(t).data ?? fallback;
  const country = f.property?.countryCode ?? f.city?.countryCode ?? null;
  return GuestStaySchema.parse({
    reservationId: r.id,
    guestFirstName: f.guestFirstName ? f.guestFirstName.slice(0, 100) : null,
    language,
    stage,
    property: {
      name: (f.property?.name ?? f.unit.name).slice(0, 200),
      addressLine: f.property?.publicAddress?.slice(0, 300) ?? null,
      city: (f.property?.cityName ?? f.city?.name ?? null)?.slice(0, 100) ?? null,
    },
    unit: {
      name: f.unit.name.slice(0, 200),
      floorInfo: f.unit.locationInBuilding?.slice(0, 200) ?? null,
    },
    timeZone: r.timeZone,
    checkIn: {
      date: r.arrivalDate,
      time: time(r.checkInTime, '15:00'),
      at: r.checkInAt.toISOString(),
    },
    checkOut: {
      date: r.departureDate,
      time: time(r.checkOutTime, '11:00'),
      at: r.checkOutAt.toISOString(),
    },
    checkInSteps: steps.map((s, i) => ({
      order: i + 1,
      title: guestText(s.title, 200),
      instructions: guestText(s.instructions, 2000),
    })),
    access: {
      method: accessMethodOf(steps),
      codeDelivery: extras.reservationHasCode
        ? 'before_arrival_message'
        : hasBackupKeyBox(f)
          ? 'backup_code_reveal'
          : 'not_applicable',
      backupCodeAvailable: extras.backupCodeAvailable,
    },
    wifi:
      during && now < r.checkOutAt && f.unit.wifiSsid && extras.wifiPassword
        ? {
            networkName: f.unit.wifiSsid.slice(0, 100),
            password: extras.wifiPassword.slice(0, 100),
          }
        : null,
    houseRules: houseRulesOf(f),
    guide: extras.guide,
    support: {
      emergencyPhone: country && EMERGENCY_112.has(country.toUpperCase()) ? '112' : null,
      channels: ['voice', 'web_chat'],
    },
  });
};
