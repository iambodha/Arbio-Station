import type { ResolvedUnit } from '../data/source.js';
import type { AffectedReservation, Case } from '../domain/case.js';
import type { GuestLanguage } from './templates.js';

/**
 * Curated guest tips. Each one is hand-written from a named source in the pack, so the guest
 * gets the useful part (where, when) and never internal details (prices we pay, staff names).
 */
export interface GuestTip {
  readonly id: string;
  readonly source: string;
  readonly applies: (input: {
    readonly case: Case;
    readonly me: AffectedReservation;
    readonly unit: ResolvedUnit | undefined;
  }) => boolean;
  readonly text: Readonly<Record<GuestLanguage, string>>;
}

const hasWorking = (unit: ResolvedUnit | undefined, name: string) =>
  unit?.unit.equipmentAndAmenities.some((e) => e.name === name && e.status === 'operational') ??
  false;

const waitsForCleaning = (c: Case, me: AffectedReservation) =>
  c.waitingReason === 'cleaning' || (me.relation === 'arriving' && c.category === 'stay_change');

export const GUEST_TIPS: readonly GuestTip[] = [
  {
    id: 'electric_heater',
    source:
      'units.json equipment "Electric heater"; job 31370298 note "Heater stays in the flat, hallway cupboard"',
    applies: ({ case: c, me, unit }) =>
      c.category === 'heating_hot_water' &&
      me.relation !== 'arriving' &&
      hasWorking(unit, 'Electric heater'),
    text: {
      en: 'There is an electric heater in the hallway cupboard you can use in the meantime.',
      de: 'Im Flurschrank steht ein Elektroheizer, den Sie in der Zwischenzeit nutzen können.',
    },
  },
  {
    id: 'luggage_vienna',
    source:
      'knowledge kne-ad1a1d43d3f8 "Luggage storage Vienna"; units.json Top 7 facilities.storage',
    applies: ({ case: c, me, unit }) => unit?.cityName === 'Wien' && waitsForCleaning(c, me),
    text: {
      en: 'Our Vienna buildings have no luggage storage. Vienna Hauptbahnhof has lockers and a staffed luggage service, open 6:00 to 22:00.',
      de: 'In unseren Wiener Häusern gibt es keine Gepäckaufbewahrung. Am Wiener Hauptbahnhof gibt es Schließfächer und eine Gepäckaufbewahrung, geöffnet von 6:00 bis 22:00 Uhr.',
    },
  },
  {
    id: 'luggage_lindenhof',
    source: 'knowledge kne-c8bca49063ac "Lindenhof house manual"',
    applies: ({ case: c, me, unit }) =>
      unit?.property.resourceId === 'prp-0efd576848a5' && waitsForCleaning(c, me),
    text: {
      en: 'There is no luggage storage in the building. The shop "Bags & More" on Kastanienallee stores bags (open 9:00 to 20:00).',
      de: 'Im Haus gibt es keine Gepäckaufbewahrung. Der Laden „Bags & More“ in der Kastanienallee bewahrt Gepäck auf (9:00 bis 20:00 Uhr).',
    },
  },
  {
    id: 'smoke_detector_hofgarten',
    source: 'knowledge kne-43feb2ed2cf0 "Hofgarten: smoke detectors"',
    applies: ({ case: c, me, unit }) =>
      c.category === 'safety' &&
      me.relation !== 'arriving' &&
      unit?.property.resourceId === 'prp-2a58d584daf5',
    text: {
      en: 'The battery cannot be removed. To stop the beeping you may twist the detector off its ceiling mount. Please leave it in the flat: we are bringing a new one.',
      de: 'Die Batterie lässt sich nicht entfernen. Um das Piepen zu stoppen, dürfen Sie den Melder von der Deckenhalterung abdrehen. Bitte lassen Sie ihn in der Wohnung: Wir bringen einen neuen.',
    },
  },
];
