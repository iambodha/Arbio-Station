import type { RegionConfig } from '../config/teams.js';
import type { TeamId } from '../domain/enums.js';
import type { TimeZone } from '../shared/time.js';
import type {
  AccessCode,
  CheckInStep,
  ConversationRecord,
  EmailRecord,
  HouseRules,
  JobRecord,
  KnowledgeRecord,
  PersonRecord,
  PointOfContact,
  PropertyLayerRecord,
  ReservationRecord,
  SituationRecord,
  SmartLockDevice,
  UnitRecord,
} from './schemas.js';

/** A unit with everything it inherits from building, property and city. Unit values win. */
export interface ResolvedUnit {
  readonly unit: UnitRecord;
  readonly building: PropertyLayerRecord;
  readonly property: PropertyLayerRecord;
  readonly city: PropertyLayerRecord;
  readonly name: string;
  readonly cityName: string;
  readonly region: RegionConfig;
  readonly timeZone: TimeZone;
  readonly houseRules: HouseRules;
  readonly checkInTime: string;
  readonly checkOutTime: string;
  /** Ordered gate → house door → apartment door. A unit step replaces an inherited step at the same access point. */
  readonly checkInSteps: readonly CheckInStep[];
  /** Notes from every layer, most specific first. */
  readonly operationalNotes: readonly { readonly layerId: string; readonly text: string }[];
  /** Contacts from the most specific layer that has any. */
  readonly pointOfContacts: readonly PointOfContact[];
  readonly propertyOwner: PointOfContact | null;
  readonly buildingManagement: PointOfContact | null;
  readonly smartLockIds: readonly string[];
}

export interface ReservationTimes {
  readonly checkInAt: Date;
  readonly checkOutAt: Date;
}

export type StayRelation = 'in_stay' | 'arriving';

export interface StayInWindow {
  readonly reservation: ReservationRecord;
  readonly relation: StayRelation;
  readonly times: ReservationTimes;
}

export type TeamAvailability = 'regular' | 'on_call' | 'off';

/**
 * Read-only port over Arbio's data. The in-memory implementation is backed by the data pack;
 * a Postgres or API-backed implementation can replace it without touching the core.
 */
export interface ArbioDataSource {
  readonly snapshotAt: Date;

  unit(unitId: string): UnitRecord | undefined;
  units(): readonly UnitRecord[];
  layer(resourceId: string): PropertyLayerRecord | undefined;
  resolveUnit(unitId: string): ResolvedUnit | undefined;
  buildingIdOf(unitId: string): string | undefined;
  propertyIdOf(unitId: string): string | undefined;
  unitsInBuilding(buildingId: string): readonly UnitRecord[];
  unitsInCity(cityName: string): readonly UnitRecord[];
  shareBuilding(unitA: string, unitB: string): boolean;

  reservation(reservationId: string): ReservationRecord | undefined;
  reservationsForUnit(unitId: string): readonly ReservationRecord[];
  /** Reservations (not cancelled/expired/no-show) whose stay overlaps [from, to). */
  reservationsOverlapping(unitId: string, from: Date, to: Date): readonly ReservationRecord[];
  /** Guests in the flat at `from`, or arriving before `to`. Works for a unit or a whole building. */
  activeAndUpcoming(
    target: { readonly unitId: string } | { readonly buildingId: string },
    from: Date,
    to: Date,
  ): readonly StayInWindow[];
  /** Reservations arriving on a local date (YYYY-MM-DD). */
  arrivalsOn(unitId: string, date: string): readonly ReservationRecord[];
  reservationTimes(reservation: ReservationRecord): ReservationTimes;

  people(): readonly PersonRecord[];
  personByName(name: string): PersonRecord | undefined;
  teamAvailability(team: TeamId, at: Date): TeamAvailability;
  isTeamAvailable(team: TeamId, at: Date, opts?: { readonly includeOnCall?: boolean }): boolean;

  jobs(): readonly JobRecord[];
  jobsForUnit(unitId: string): readonly JobRecord[];
  jobsForReservation(reservationId: string): readonly JobRecord[];

  smartLocks(): readonly SmartLockDevice[];
  smartLock(lockId: string): SmartLockDevice | undefined;
  unitIdsForLock(lockId: string): readonly string[];
  accessCodesForReservation(reservationId: string): readonly AccessCode[];

  knowledgeLinkedTo(resourceId: string): readonly KnowledgeRecord[];
  /** Knowledge for the unit, its building, property and city. */
  knowledgeForUnit(unitId: string): readonly KnowledgeRecord[];

  conversation(conversationId: string): ConversationRecord | undefined;
  conversationsForReservation(reservationId: string): readonly ConversationRecord[];

  emails(): readonly EmailRecord[];
  situations(): readonly SituationRecord[];
  situation(id: string): SituationRecord | undefined;
}
