import { type ArbioDataSource, createArbioDataSource, defaultConfig } from '@arbio-station/tickets';
import type { ArbioPack } from './pack-types.js';

/**
 * Lookups over the (scrubbed) pack used by the transform: hierarchy chains, time zones, names.
 * Built on the tickets in-memory data source so the importer resolves the hierarchy exactly the
 * way the case core does (ids are untouched by scrubbing, so relations are identical).
 */
export interface PackIndex {
  readonly pack: ArbioPack;
  readonly ds: ArbioDataSource;
  /** [unit, building, property, city]. */
  chainOfUnit(unitId: string): readonly string[];
  /** [node, ...ancestors] for a property-layer id or a unit id. */
  chainOfNode(nodeId: string): readonly string[];
  countryOfNode(nodeId: string): string | undefined;
  timeZoneOfNode(nodeId: string): string;
  unitOfReservation(reservationId: string): string | undefined;
  unitName(unitId: string): string;
  nodeName(nodeId: string): string;
  /** Short designator from building notes, e.g. "Front building (Vorderhaus)". */
  buildingLabel(buildingId: string): string | null;
}

const TZ: Record<string, string> = {
  DE: defaultConfig.regions.DE.timeZone,
  AT: defaultConfig.regions.AT.timeZone,
};

export const buildPackIndex = (pack: ArbioPack): PackIndex => {
  const ds = createArbioDataSource(pack);
  const layerById = new Map(pack.propertyLayers.map((l) => [l.resourceId, l]));
  const layerByPms = new Map(pack.propertyLayers.map((l) => [l.pmsId, l]));
  const unitById = new Map(pack.units.map((u) => [u.resourceId, u]));

  const chainOfNode = (nodeId: string): string[] => {
    const unit = unitById.get(nodeId);
    const out: string[] = [];
    let parentPms: string | null | undefined;
    if (unit) {
      out.push(unit.resourceId);
      parentPms = unit.parent;
    } else {
      const layer = layerById.get(nodeId);
      if (!layer) return [nodeId];
      out.push(layer.resourceId);
      parentPms = layer.parent;
    }
    while (parentPms) {
      const parent = layerByPms.get(parentPms);
      if (!parent) break;
      out.push(parent.resourceId);
      parentPms = parent.parent;
    }
    return out;
  };

  const countryOfNode = (nodeId: string): string | undefined => {
    for (const id of chainOfNode(nodeId)) {
      const layer = layerById.get(id);
      if (layer?.layer === 'city' && layer.country) return layer.country;
    }
    return undefined;
  };

  const buildingLabel = (buildingId: string): string | null => {
    const notes = layerById.get(buildingId)?.operationalInfo?.notes ?? '';
    const head = /^([^:.]{3,40}):/.exec(notes)?.[1]?.trim();
    return head && /building|haus|wing|flügel/i.test(head) ? head : null;
  };

  const nodeName = (nodeId: string): string => {
    const unit = unitById.get(nodeId);
    if (unit) return unit.profile.name;
    const layer = layerById.get(nodeId);
    if (!layer) return nodeId;
    if (layer.layer === 'city') return layer.city ?? layer.idReference;
    if (layer.layer === 'property') return layer.profile?.name ?? layer.idReference;
    const property = layer.parent ? layerByPms.get(layer.parent) : undefined;
    const base = property?.profile?.name ?? 'Building';
    return `${base} · ${buildingLabel(nodeId) ?? layer.idReference}`;
  };

  return {
    pack,
    ds,
    chainOfUnit: (unitId) => chainOfNode(unitId),
    chainOfNode,
    countryOfNode,
    timeZoneOfNode: (nodeId) => TZ[countryOfNode(nodeId) ?? 'DE'] ?? 'Europe/Berlin',
    unitOfReservation: (id) => ds.reservation(id)?.unitResourceId,
    unitName: (id) => unitById.get(id)?.profile.name ?? id,
    nodeName,
    buildingLabel,
  };
};
