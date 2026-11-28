import type { ActionType, Category, Priority, TaskKind, TeamId } from '../domain/enums.js';
import {
  ACTION_POLICY,
  type ActionPolicyRule,
  COMPENSATION_LADDER,
  COMPENSATION_SHARE_OF_NIGHTLY_RATE,
  type CompensationStep,
} from './actions.js';
import {
  CLEANER_AVAILABILITY,
  type CleanerAvailabilityRule,
  REGIONS,
  type RegionConfig,
  TEAM_AVAILABILITY,
  type TeamAvailabilityRule,
} from './teams.js';

export type SlaRule =
  | { readonly kind: 'minutes'; readonly minutes: number }
  | { readonly kind: 'end_of_working_day' };

export interface SharedBuildingSystem {
  readonly categories: readonly Category[];
  readonly runBy: string;
  readonly source: string;
}

export interface FallbackRoute {
  /** When this team is off duty and the work cannot wait ... */
  readonly fromTeam: TeamId;
  /** ... this team takes it, within its own limits. */
  readonly toTeam: TeamId;
  readonly taskKinds: readonly TaskKind[];
  readonly actionTypes: readonly ActionType[];
  readonly source: string;
}

export interface PriorityFloor {
  readonly category: Category;
  readonly minimum: Priority;
  readonly onlyWhenVulnerableGuests: boolean;
}

export interface CoreConfig {
  readonly teams: Readonly<Record<TeamId, TeamAvailabilityRule>>;
  readonly cleaners: readonly CleanerAvailabilityRule[];
  readonly regions: Readonly<Record<'DE' | 'AT', RegionConfig>>;
  readonly sla: Readonly<Record<Priority, SlaRule>>;
  readonly dueSoonMinutes: Readonly<Record<Priority, number>>;
  readonly priorityFloors: readonly PriorityFloor[];
  readonly buildingEmergency: {
    readonly categories: readonly Category[];
    readonly firstGuestMessageMinutes: number;
    readonly guestUpdateEveryMinutes: number;
    readonly callAgainAfterMinutes: number;
    readonly pmLeadDecidesAfterMinutes: number;
  };
  readonly ownerConsent: {
    readonly defaultBudgetEur: number;
    readonly budgetByPropertyId: Readonly<Record<string, number>>;
    /** Only these channels count as consent "in writing". */
    readonly writtenChannels: readonly ('email' | 'letter' | 'phone' | 'in_person')[];
    /** Safety and access fixes are never blocked waiting for consent. */
    readonly neverBlockCategories: readonly Category[];
    readonly pmLeadOverride: {
      readonly afterMinutes: number;
      readonly categories: readonly Category[];
      readonly priorities: readonly Priority[];
    };
  };
  readonly actions: Readonly<Record<keyof typeof ACTION_POLICY, ActionPolicyRule>>;
  readonly compensationLadder: readonly CompensationStep[];
  readonly compensationShare: Readonly<Record<'minor' | 'major' | 'severe', number>>;
  readonly sharedBuildingSystems: Readonly<Record<string, SharedBuildingSystem>>;
  readonly incidentMergeWindowMinutes: number;
  readonly incidentAffectedLookaheadHours: number;
  readonly fallbackRoutes: readonly FallbackRoute[];
  readonly detectors: {
    readonly lockBatteryThresholdPercent: number;
    readonly lockBatteryArrivalWithinHours: number;
    readonly outOfOrderLookaheadHours: number;
    readonly doubleBookingLookaheadDays: number;
    readonly cancelPenaltyHours: number;
    readonly cleanerDayOffLookaheadDays: number;
  };
  readonly cleaning: {
    readonly fallbackDurationMinutes: number;
    readonly roundToMinutes: number;
  };
}

export const defaultConfig: CoreConfig = {
  teams: TEAM_AVAILABILITY,
  cleaners: CLEANER_AVAILABILITY,
  regions: REGIONS,
  // HOW_WE_WORK rules, "How fast". Urgent "at once" is read as 5 minutes (borrowed from §11.3).
  sla: {
    urgent: { kind: 'minutes', minutes: 5 },
    high: { kind: 'minutes', minutes: 120 },
    medium: { kind: 'end_of_working_day' },
    low: { kind: 'minutes', minutes: 24 * 60 },
  },
  dueSoonMinutes: { urgent: 2, high: 30, medium: 60, low: 120 },
  priorityFloors: [
    { category: 'safety', minimum: 'urgent', onlyWhenVulnerableGuests: false },
    { category: 'access', minimum: 'high', onlyWhenVulnerableGuests: false },
    { category: 'heating_hot_water', minimum: 'high', onlyWhenVulnerableGuests: false },
    { category: 'heating_hot_water', minimum: 'urgent', onlyWhenVulnerableGuests: true },
    { category: 'mould_damp', minimum: 'high', onlyWhenVulnerableGuests: true },
  ],
  buildingEmergency: {
    categories: ['heating_hot_water', 'water', 'power', 'access'],
    firstGuestMessageMinutes: 5,
    guestUpdateEveryMinutes: 30,
    callAgainAfterMinutes: 15,
    pmLeadDecidesAfterMinutes: 60,
  },
  ownerConsent: {
    // Assumption (RULES.md): only Lindenhof states a budget; everyone else gets the same 300 EUR.
    defaultBudgetEur: 300,
    budgetByPropertyId: { 'prp-0efd576848a5': 300 },
    writtenChannels: ['email', 'letter'],
    neverBlockCategories: ['safety', 'access'],
    pmLeadOverride: {
      afterMinutes: 60,
      categories: ['heating_hot_water', 'water'],
      priorities: ['urgent'],
    },
  },
  actions: ACTION_POLICY,
  compensationLadder: COMPENSATION_LADDER,
  compensationShare: COMPENSATION_SHARE_OF_NIGHTLY_RATE,
  sharedBuildingSystems: {
    'bld-c4dd6b9eba2c': {
      categories: ['heating_hot_water'],
      runBy: 'HV Brandl',
      source:
        'properties.json bld-c4dd6b9eba2c: "central gas heating and hot water for the whole building, run by HV Brandl"; knowledge kne-354d3eb61abf',
    },
    'bld-51c890fc63a9': {
      categories: ['access'],
      runBy: 'Kanalbogen Hausverwaltung',
      source:
        'properties.json bld-51c890fc63a9 + prp-2907a8a99479: building door code and garage gate are run by the building management',
    },
    'bld-9582c4544209': {
      categories: ['heating_hot_water'],
      runBy: 'Hausverwaltung Pichler & Söhne',
      source: 'units.json Hofgarten units: technical.heating "Gas central heating of the building"',
    },
  },
  incidentMergeWindowMinutes: 12 * 60,
  incidentAffectedLookaheadHours: 24,
  fallbackRoutes: [
    {
      fromTeam: 'guest_experience',
      toTeam: 'guest_comm_de_at',
      taskKinds: ['decide_compensation'],
      actionTypes: ['offer_compensation'],
      source: 'HOW_WE_WORK §5.4: on weekends Guest Communication decides (within its limits).',
    },
  ],
  detectors: {
    lockBatteryThresholdPercent: 20,
    lockBatteryArrivalWithinHours: 24,
    outOfOrderLookaheadHours: 72,
    doubleBookingLookaheadDays: 14,
    cancelPenaltyHours: 48,
    cleanerDayOffLookaheadDays: 14,
  },
  cleaning: {
    fallbackDurationMinutes: 180,
    roundToMinutes: 15,
  },
};

export type { ActionPolicyRule, CompensationStep, RegionConfig, TeamAvailabilityRule };
export { ACTION_POLICY, CLEANER_AVAILABILITY, COMPENSATION_LADDER, REGIONS, TEAM_AVAILABILITY };
