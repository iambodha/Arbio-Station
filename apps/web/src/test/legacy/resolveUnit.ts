import { raw } from './data';
import type { RawUnit, RawLayer, RawHouseRules, RawCheckInStep, RawAmenity } from './data';

export type ResolvedUnit = {
  unit: RawUnit; property: RawLayer; building: RawLayer; city: RawLayer;
  timeZone: 'Europe/Berlin' | 'Europe/Vienna';
  houseRules: RawHouseRules | null;
  checkInSteps: (RawCheckInStep & { layer: 'property' | 'building' | 'unit' })[];
  wifi: { ssid: string; password: string; routerLocation: string | null } | null;
  technical: { heating?: string; boiler?: string; water?: string; electrical?: string };
  amenities: RawAmenity[];
};

const TECH = ['heating', 'boiler', 'water', 'electrical'] as const;

export function resolveUnit(unitId: string): ResolvedUnit {
  const unit = raw.units.find(u => u.resourceId === unitId);
  if (!unit) throw new Error(`unit not found: ${unitId}`);
  const byPms = (id: string | null, what: string): RawLayer => {
    const l = raw.properties.find(p => p.pmsId === id);
    if (!l) throw new Error(`${what} not found for unit ${unitId}`);
    return l;
  };
  const building = byPms(unit.parent, 'building');
  const property = byPms(building.parent, 'property');
  const city = byPms(property.parent, 'city');
  const chain: RawLayer[] = [unit, building, property, city];
  const first = <T>(pick: (l: RawLayer) => T | null | undefined): T | null =>
    chain.map(pick).find(v => v != null) ?? null;

  const technical: ResolvedUnit['technical'] = {};
  for (const k of TECH) {
    const v = first(l => l.profile?.technical?.[k]);
    if (v) technical[k] = v;
  }
  const steps = ([['property', property], ['building', building], ['unit', unit]] as const).flatMap(([layer, l]) =>
    [...(l.accessInfo?.checkInSteps ?? [])].sort((a, b) => a.order - b.order).map(s => ({ ...s, layer })));

  return {
    unit, property, building, city,
    timeZone: city.pmsId.startsWith('7002') || /wien|vienna/i.test(city.city ?? '') ? 'Europe/Vienna' : 'Europe/Berlin',
    houseRules: first(l => l.houseRules),
    checkInSteps: steps,
    wifi: first(l => l.profile?.wifiDetails),
    technical,
    amenities: (first(l => (l.equipmentAndAmenities?.length ? l.equipmentAndAmenities : null)) ?? []),
  };
}
