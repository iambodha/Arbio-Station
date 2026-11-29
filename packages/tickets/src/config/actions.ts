import type { ActionType, TeamId, Tier } from '../domain/enums.js';

/**
 * Who has to approve an action, before it is resolved against a case.
 * - region_pm / region_pm_lead resolve to property_management_de or _at by the unit's city.
 * - compensation_ladder resolves by amount (COMPENSATION_LADDER).
 * - on_duty_guest_experience_else_pm_lead: Guest Experience when it is on duty, otherwise the
 *   Property Management lead (weekends, evenings). Used for hotel and move decisions.
 */
export type ApproverRule =
  | { readonly kind: 'none' }
  | { readonly kind: 'team'; readonly team: TeamId }
  | { readonly kind: 'region_pm' }
  | { readonly kind: 'region_pm_lead' }
  | { readonly kind: 'compensation_ladder' }
  | { readonly kind: 'on_duty_guest_experience_else_pm_lead' };

export type OwnerConsentRule = 'never' | 'over_budget' | 'always';

export interface ActionPolicyRule {
  readonly tier: Tier;
  readonly approver: ApproverRule;
  readonly ownerConsent: OwnerConsentRule;
  /** The Property Management lead may decide without the owner (urgent heating/water only). */
  readonly pmLeadMayOverrideConsent: boolean;
  /** An amount (EUR) is required to evaluate the policy. */
  readonly needsAmount: boolean;
  readonly why: string;
}

export const ACTION_POLICY: Readonly<Record<ActionType, ActionPolicyRule>> = {
  send_guest_message: {
    tier: 'safe_auto',
    approver: { kind: 'none' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Templated status message to the guest of this case.',
  },
  share_self_help_tip: {
    tier: 'safe_auto',
    approver: { kind: 'none' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Curated tip from unit data or knowledge (reset boiler, use the heater).',
  },
  create_job: {
    tier: 'safe_auto',
    approver: { kind: 'none' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'HOW_WE_WORK §7.2: whoever finds the problem creates a repair job.',
  },
  resend_access_code: {
    tier: 'safe_auto',
    approver: { kind: 'none' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: "Re-sends the guest's own code for their own reservation.",
  },
  send_backup_key_code: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'guest_comm_de_at' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Backup key codes open a key box; a person confirms first (HOW_WE_WORK §6.2).',
  },
  remote_unlock: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'guest_comm_de_at' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Opening a door remotely is a security decision (HOW_WE_WORK §6.1).',
  },
  dispatch_field_ops: {
    tier: 'one_tap',
    approver: { kind: 'region_pm' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Sends the local on-call colleague to the flat.',
  },
  book_technician: {
    tier: 'one_tap',
    approver: { kind: 'region_pm' },
    ownerConsent: 'over_budget',
    pmLeadMayOverrideConsent: true,
    needsAmount: true,
    why: 'HOW_WE_WORK §7.3: Property Management decides within budget; over budget needs the owner (§7.5).',
  },
  replace_equipment: {
    tier: 'one_tap',
    approver: { kind: 'region_pm' },
    ownerConsent: 'over_budget',
    pmLeadMayOverrideConsent: true,
    needsAmount: true,
    why: 'Replacing a broken item within budget (smoke detector, kettle).',
  },
  change_to_flat: {
    tier: 'human_only',
    approver: { kind: 'region_pm' },
    ownerConsent: 'always',
    pmLeadMayOverrideConsent: false,
    needsAmount: true,
    why: 'Any change to the building or the flat needs written owner consent (HOW_WE_WORK rules).',
  },
  approve_late_checkout: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'guest_comm_de_at' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'HOW_WE_WORK §1. Becomes human_only when the cleaning cannot finish before a same-day check-in.',
  },
  approve_early_checkin: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'guest_comm_de_at' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'HOW_WE_WORK §2. Becomes human_only when the flat is not clean in time.',
  },
  extend_stay: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'guest_comm_de_at' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'HOW_WE_WORK §3.',
  },
  offer_compensation: {
    tier: 'one_tap',
    approver: { kind: 'compensation_ladder' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: true,
    why: 'HOW_WE_WORK rules: Guest Communication within limits, then Guest Experience, then senior + FinOps.',
  },
  refund: {
    tier: 'human_only',
    approver: { kind: 'compensation_ladder' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: true,
    why: 'Money back to the guest. A refund alone never closes a case.',
  },
  relocate_guest: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'guest_comm_de_at' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'HOW_WE_WORK §10: hold the unit before telling the guest, one option, honest about downgrades. One tap for Guest Communication (Arbio feedback spec; RULES.md D11).',
  },
  book_hotel: {
    tier: 'one_tap',
    approver: { kind: 'on_duty_guest_experience_else_pm_lead' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Only when no Arbio unit is free (HOW_WE_WORK §10.3).',
  },
  block_calendar: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'central_ops' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Central Ops owns calendars and availability.',
  },
  cancel_reservation: {
    tier: 'human_only',
    approver: { kind: 'team', team: 'central_ops' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Cancelling within 48 h of arrival is penalised by the platforms (HOW_WE_WORK §10).',
  },
  release_backup_code: {
    tier: 'one_tap',
    approver: { kind: 'team', team: 'guest_comm_de_at' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Shows a backup access code to the verified guest of this reservation, within the booking window. The code is never stored, logged or put into proposals (SECURITY.md).',
  },
  contact_owner: {
    tier: 'human_only',
    approver: { kind: 'region_pm' },
    ownerConsent: 'never',
    pmLeadMayOverrideConsent: false,
    needsAmount: false,
    why: 'Owners talk only to Property Management (HOW_WE_WORK rules).',
  },
};

/**
 * Compensation limits in EUR. PLACEHOLDERS: the pack gives no amounts (HOW_WE_WORK intro).
 * Each step may approve up to `upToEur`; above the last finite step it is senior + FinOps.
 */
export type CompensationStep =
  | { readonly approver: 'guest_comm_de_at'; readonly upToEur: number }
  | { readonly approver: 'guest_experience'; readonly upToEur: number }
  | { readonly approver: 'finops_and_senior'; readonly upToEur: null };

export const COMPENSATION_LADDER: readonly CompensationStep[] = [
  { approver: 'guest_comm_de_at', upToEur: 100 },
  { approver: 'guest_experience', upToEur: 500 },
  { approver: 'finops_and_senior', upToEur: null },
];

/**
 * Suggested compensation: share of the nightly rate per affected night, by severity.
 * Inputs never include review threats or the guest's demand (HOW_WE_WORK rules).
 */
export const COMPENSATION_SHARE_OF_NIGHTLY_RATE: Readonly<
  Record<'minor' | 'major' | 'severe', number>
> = {
  minor: 0.2,
  major: 0.5,
  severe: 1,
};

/**
 * Actions that hand an access code to someone. ExecuteAction never runs them: a code leaves the
 * system only through ReleaseBackupCode, to the verified guest (SECURITY.md, Phase 4).
 */
export const CODE_RELEASE_ACTIONS: readonly ActionType[] = [
  'release_backup_code',
  'send_backup_key_code',
  'resend_access_code',
];

/**
 * Actions the system can record but never run: ExecuteAction refuses code-release actions and
 * ReleaseBackupCode only takes release_backup_code. They must not keep a case from closing
 * (INTEGRATION_ANALYSIS §9.6 #9); the code itself goes out via release_backup_code.
 */
export const NEVER_EXECUTABLE_ACTIONS: readonly ActionType[] = CODE_RELEASE_ACTIONS.filter(
  (t) => t !== 'release_backup_code',
);
