import type { RequestItem } from '../domain/intent.js';

/**
 * Rules for guest requests from the app catalog (RULES.md "Guest requests"). HOW_WE_WORK §5:
 * there is no reliable list of what each flat has, so Station reads the flat's equipment list
 * and otherwise asks the cleaning partner to bring the item with a job in the plan.
 */
export const REQUEST_RULES: {
  /** Items are in the flat by this local time (today, or tomorrow when it is too late). */
  readonly itemDeliverBy: string;
  /** The cleaning partner needs this many hours before itemDeliverBy to bring it the same day. */
  readonly itemLeadHours: number;
  /** Equipment names (lower case) in units.json that count as the item already in the flat. */
  readonly itemEquipmentNames: Readonly<Record<RequestItem, readonly string[]>>;
} = {
  itemDeliverBy: '18:00',
  itemLeadHours: 2,
  itemEquipmentNames: {
    baby_cot: ['baby cot', 'travel cot'],
    high_chair: ['high chair'],
    towels: ['extra towels'],
    bedding: [],
    other: [],
  },
};
