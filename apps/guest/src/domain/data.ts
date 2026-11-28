import units from '../../../../arbio_data/data/units.json';
import properties from '../../../../arbio_data/data/properties.json';
import reservations from '../../../../arbio_data/data/reservations.json';
import smartLocks from '../../../../arbio_data/data/smart_locks.json';
import knowledge from '../../../../arbio_data/data/knowledge.json';
import conversations from '../../../../arbio_data/data/conversations.json';
import situations from '../../../../arbio_data/data/situations.json';

// Raw* = only the fields the app reads. Anything else in the JSON is deliberately untyped.
export type RawNamedText = { name: string; description: string };
export type RawHouseRules = {
  checkOutTime: string | null;
  checkOutInstructions: RawNamedText[] | null;
  garbageDisposal: { collectionSchedule: string | null; wasteSeparationInfo: string | null } | null;
};
export type RawCheckInStep = {
  resourceId: string; order: number; name: string; description: string | null;
  accessMethods: { type: string; instructions: string | null }[];
  lock: { smartLockResourceId: string | null } | null;
};
export type RawAmenity = {
  resourceId: string; name: string; location: string | null; status: string;
  statusNote: string | null; suppressed: boolean;
};
type RawProfile = {
  name?: string; floor?: number | null; city?: string;
  technical?: { heating?: string | null; boiler?: string | null; water?: string | null; electrical?: string | null } | null;
  wifiDetails?: { ssid: string; password: string; routerLocation: string | null } | null;
};
export type RawLayer = {
  resourceId: string; layer: 'city' | 'property' | 'building' | 'unit'; pmsId: string; parent: string | null;
  city?: string; profile?: RawProfile | null;
  houseRules?: RawHouseRules | null;
  accessInfo?: { checkInSteps: RawCheckInStep[] } | null;
  equipmentAndAmenities?: RawAmenity[] | null;
};
export type RawUnit = RawLayer & { layer: 'unit' };
export type RawReservation = {
  resourceId: string; externalId: string; unitResourceId: string; channelName: string;
  arrivalDate: string; departureDate: string; checkInTime: string; checkOutTime: string;
  guest: {
    firstName: string; preferredLanguage: string | null;
    composition: { adults: number; children: number; infants: number; pets: number };
  };
};
export type RawSmartLocks = {
  devices: { resourceId: string; name: string }[];
  accessCodes: { smartLockResourceId: string; reservationResourceId: string; code: string; validFrom: string; validUntil: string; status: string }[];
};
export type RawKnowledge = {
  resourceId: string; status: string; aiEligible: boolean;
  latestRevision: { title: string; tags: string[]; bodyMarkdown: string };
  links: { resourceType: string; resourceId: string }[];
};

export const raw = {
  units: units as unknown as RawUnit[],
  properties: properties as unknown as RawLayer[],
  reservations: reservations as unknown as RawReservation[],
  smartLocks: smartLocks as unknown as RawSmartLocks,
  knowledge: knowledge as unknown as RawKnowledge[],
  conversations: conversations as unknown[],
  situations: situations as unknown[],
};

export function findReservation(idOrExternalId: string): RawReservation | null {
  return raw.reservations.find(r => r.resourceId === idOrExternalId || r.externalId === idOrExternalId) ?? null;
}
