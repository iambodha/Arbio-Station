import { z } from 'zod';

/** Arbio's internal teams (people.json, type "Team"). External parties are not teams here. */
export const TeamIdSchema = z.enum([
  'guest_comm_de_at',
  'property_management_de',
  'property_management_at',
  'guest_experience',
  'central_ops',
  'finops',
]);
export type TeamId = z.infer<typeof TeamIdSchema>;

/** Guest Communication fixes first and stays responsible for the guest (HOW_WE_WORK, rules). */
export const GUEST_OWNER_TEAM: TeamId = 'guest_comm_de_at';

export const PrioritySchema = z.enum(['urgent', 'high', 'medium', 'low']);
export type Priority = z.infer<typeof PrioritySchema>;

export const PRIORITY_RANK: Readonly<Record<Priority, number>> = {
  urgent: 3,
  high: 2,
  medium: 1,
  low: 0,
};

export const ScopeSchema = z.enum(['reservation', 'unit', 'building', 'property']);
export type Scope = z.infer<typeof ScopeSchema>;

export const CategorySchema = z.enum([
  'heating_hot_water',
  'water',
  'power',
  'access',
  'cleaning',
  'equipment',
  'internet',
  'safety',
  'pests',
  'mould_damp',
  'noise',
  'double_booking',
  'stay_change',
  'compensation',
  'relocation',
  'parking',
  'item_request',
  'other',
]);
export type Category = z.infer<typeof CategorySchema>;

export const CaseStatusSchema = z.enum([
  'open',
  'in_progress',
  'awaiting_approval',
  'waiting_on_guest',
  'waiting_on_external',
  'fix_reported',
  'resolved_pending_guest_notice',
  'closed',
  'cancelled',
  'merged',
]);
export type CaseStatus = z.infer<typeof CaseStatusSchema>;

export const TERMINAL_STATUSES: readonly CaseStatus[] = ['closed', 'cancelled', 'merged'];

export const WaitingOnSchema = z.enum([
  'team',
  'guest',
  'approval',
  'owner_consent',
  'external_party',
  'none',
]);
export type WaitingOn = z.infer<typeof WaitingOnSchema>;

/** Why a case waits, in words a guest view can turn into plain language. */
export const WaitingReasonSchema = z.enum([
  'building_management',
  'technician_visit',
  'spare_part',
  'cleaning',
  'replacement_unit',
  'owner',
  'calendar',
]);
export type WaitingReason = z.infer<typeof WaitingReasonSchema>;

export const GuestFacingStatusSchema = z.enum([
  'received',
  'working_on_it',
  'waiting_for_partner',
  'waiting_for_you',
  'fixed_please_confirm',
  'resolved',
  'closed',
]);
export type GuestFacingStatus = z.infer<typeof GuestFacingStatusSchema>;

export const TierSchema = z.enum(['safe_auto', 'one_tap', 'human_only']);
export type Tier = z.infer<typeof TierSchema>;

export const ActionStateSchema = z.enum(['proposed', 'approved', 'rejected', 'executed']);
export type ActionState = z.infer<typeof ActionStateSchema>;

export const ActionTypeSchema = z.enum([
  'send_guest_message',
  'share_self_help_tip',
  'create_job',
  'resend_access_code',
  'send_backup_key_code',
  'remote_unlock',
  'dispatch_field_ops',
  'book_technician',
  'replace_equipment',
  'change_to_flat',
  'approve_late_checkout',
  'approve_early_checkin',
  'extend_stay',
  'offer_compensation',
  'refund',
  'relocate_guest',
  'book_hotel',
  'block_calendar',
  'cancel_reservation',
  'contact_owner',
  /** Releases a backup access code to the verified guest of a reservation (never stored). */
  'release_backup_code',
]);
export type ActionType = z.infer<typeof ActionTypeSchema>;

/** Lifecycle of a subticket (work for exactly one team). open/in_progress/blocked are "open". */
export const SubticketStatusSchema = z.enum([
  'open',
  'in_progress',
  'blocked',
  'done',
  'cancelled',
]);
export type SubticketStatus = z.infer<typeof SubticketStatusSchema>;

export const OPEN_SUBTICKET_STATUSES: readonly SubticketStatus[] = [
  'open',
  'in_progress',
  'blocked',
];

/** Ticket tree kinds: incident (building scope, optional) → case (one guest problem) → subticket. */
export const TicketKindSchema = z.enum(['incident', 'case', 'subticket']);
export type TicketKind = z.infer<typeof TicketKindSchema>;

export const RootTicketKindSchema = z.enum(['incident', 'case']);
export type RootTicketKind = z.infer<typeof RootTicketKindSchema>;

export const WorkKindSchema = z.enum([
  'contact_guest',
  'organise_technician',
  'contact_building_management',
  'call_building_management_again',
  'pm_lead_decision',
  'replace_lock_battery',
  'fix_calendar',
  'find_replacement_unit',
  'decide_compensation',
  'move_cleaning',
  'resolve_cleaning_conflict',
  'reassign_cleaner',
  'replace_equipment',
  'repair',
  'inform_owner',
  'check_on_site',
  'update_guest_info',
  'other',
]);
export type WorkKind = z.infer<typeof WorkKindSchema>;

/** How a reservation relates to a case. Drives what that guest sees. */
export const GuestRelationSchema = z.enum(['reporter', 'in_stay', 'arriving', 'double_booked']);
export type GuestRelation = z.infer<typeof GuestRelationSchema>;

export const ExternalPartyKindSchema = z.enum([
  'technician',
  'building_management',
  'cleaning_partner',
  'owner',
  'platform',
  'provider',
  'other',
]);
export type ExternalPartyKind = z.infer<typeof ExternalPartyKindSchema>;

export const StaffRoleSchema = z.enum(['lead', 'senior']);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

export const EventSourceSchema = z.enum([
  'guest',
  'staff',
  'bot',
  'system',
  'arbio_data',
  'external_party',
]);
export type EventSource = z.infer<typeof EventSourceSchema>;

/** Audit actor type (spec wording). Derived from the event source. */
export const ActorTypeSchema = z.enum(['staff', 'guest', 'agent', 'system', 'external']);
export type ActorType = z.infer<typeof ActorTypeSchema>;

export const actorTypeOf = (source: EventSource): ActorType => {
  switch (source) {
    case 'staff':
      return 'staff';
    case 'guest':
      return 'guest';
    case 'bot':
      return 'agent';
    case 'external_party':
      return 'external';
    case 'system':
    case 'arbio_data':
      return 'system';
  }
};
