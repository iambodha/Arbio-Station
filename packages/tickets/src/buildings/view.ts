import type { ArbioDataSource } from '../data/source.js';
import type { BuildingView } from '../domain/building.js';
import type { Case } from '../domain/case.js';

export interface BuildingViewInput {
  readonly data: ArbioDataSource;
  readonly tickets: readonly Case[];
  readonly now: Date;
}

/**
 * Buildings are first-class: units, occupancy now and next 7 days, free units, open tickets
 * by priority and a nextActor summary. No personal data. STUB: lane B implements it.
 */
export const buildBuildingView = (
  _buildingId: string,
  _input: BuildingViewInput,
): BuildingView | null => {
  throw new Error('buildBuildingView: not implemented (lane B)');
};

export const listBuildingViews = (_input: BuildingViewInput): readonly BuildingView[] => {
  throw new Error('listBuildingViews: not implemented (lane B)');
};
