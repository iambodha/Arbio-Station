import { z } from 'zod';
import {
  AdapterIdSchema,
  AttachmentIdSchema,
  EvidenceIdSchema,
  StaffIdSchema,
  ToolIdSchema,
} from './ids.js';
import { JsonObjectSchema, UtcTimestampSchema } from './primitives.js';
import { component } from './registry.js';
import { type AdapterCapability, AdapterCapabilitySchema, AdapterModeSchema } from './runtime.js';
import { type Scope, ScopeSchema } from './scopes.js';

/**
 * Tool contract (A-007, ADR 0003). Every executable action is a registered tool. The planner
 * proposes tool calls; the policy engine authorizes; a durable job invokes the adapter; the
 * adapter returns a ToolReceipt. Nothing else may claim an action happened.
 */

export const SideEffectSchema = component(
  'SideEffect',
  z.enum(['none', 'idempotent', 'non_idempotent']),
  'none = read-only; idempotent = provider dedupes on our idempotency key, safe to retry; non_idempotent = a retry may duplicate the effect (SMS, payment, booking).',
);
export type SideEffect = z.infer<typeof SideEffectSchema>;

export const RetryClassSchema = component(
  'RetryClass',
  z.enum(['never', 'safe_retry', 'reconcile_then_retry', 'manual']),
  'never = one attempt; safe_retry = bounded backoff retries with the same idempotency key; reconcile_then_retry = after a timeout/unknown outcome query the provider first, retry only if it proves nothing happened (A-011); manual = a human decides.',
);
export type RetryClass = z.infer<typeof RetryClassSchema>;

/** Automation tiers (P-003). Policy may tighten a tool's tier per case, never loosen it. */
export const AutomationTierSchema = component(
  'AutomationTier',
  z.enum(['safe_auto', 'auto_notify', 'approval', 'human_only', 'forbidden']),
  'safe_auto = agent runs it; auto_notify = agent runs it and notifies the owning team; approval = a human approves first; human_only = only a human may run it (agent may draft); forbidden = never via Station.',
);
export type AutomationTier = z.infer<typeof AutomationTierSchema>;

/** What an adapter hands back. The ONLY proof that an external effect happened (A-008). */
export const ToolReceiptSchema = component(
  'ToolReceipt',
  z.object({
    adapterId: AdapterIdSchema,
    adapterMode: AdapterModeSchema,
    providerRef: z
      .string()
      .min(1)
      .max(500)
      .describe('Provider-side id: work order id, message sid, booking ref, lock command id.'),
    receivedAt: UtcTimestampSchema,
    status: z
      .enum(['accepted', 'completed', 'rejected'])
      .describe(
        'accepted = provider took the request (e.g. work order created); completed = effect done; rejected = provider refused.',
      ),
    result: JsonObjectSchema.nullable().describe("Validated against the tool's resultSchema."),
    evidenceId: EvidenceIdSchema.nullable().describe(
      'Stored raw provider response (evidence layer), if retained.',
    ),
  }),
  'Receipt returned by an integration adapter for one tool execution.',
);
export type ToolReceipt = z.infer<typeof ToolReceiptSchema>;

/**
 * A receipt the provider did NOT refuse: the only receipt that may prove execution_confirmed
 * (A-008). Whether `accepted` suffices or `completed` is needed is the tool's own semantics
 * (e.g. a work order is done when created; a technician visit is not).
 */
export const SuccessfulToolReceiptSchema = component(
  'SuccessfulToolReceipt',
  ToolReceiptSchema.extend({
    status: z
      .enum(['accepted', 'completed'])
      .describe('accepted = provider took the request; completed = effect done.'),
  }),
  'A ToolReceipt with status accepted or completed (never rejected).',
);
export type SuccessfulToolReceipt = z.infer<typeof SuccessfulToolReceiptSchema>;

/** A provider refusal: belongs on action.execution_failed, never on a confirmation. */
export const RejectedToolReceiptSchema = component(
  'RejectedToolReceipt',
  ToolReceiptSchema.extend({ status: z.literal('rejected') }),
  'A ToolReceipt with status rejected (the provider refused the request).',
);
export type RejectedToolReceipt = z.infer<typeof RejectedToolReceiptSchema>;

/** A staff member's explicit, typed statement that they performed / verified an action. */
export const HumanAssertionSchema = component(
  'HumanAssertion',
  z.object({
    assertedBy: StaffIdSchema,
    assertedAt: UtcTimestampSchema,
    kind: z.enum([
      'performed_manually',
      'confirmed_with_provider',
      'confirmed_on_site',
      'confirmed_by_guest',
    ]),
    statement: z.string().min(1).max(2000),
    providerRef: z.string().max(500).nullable(),
    evidenceIds: z.array(EvidenceIdSchema),
    attachmentIds: z.array(AttachmentIdSchema),
  }),
  'Explicit human assertion of an execution outcome (replaces the legacy free-text "result").',
);
export type HumanAssertion = z.infer<typeof HumanAssertionSchema>;

export const ExecutionProofSchema = component(
  'ExecutionProof',
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('receipt'), receipt: SuccessfulToolReceiptSchema }),
    z.object({ kind: z.literal('human_assertion'), assertion: HumanAssertionSchema }),
  ]),
  'Why an execution counts as confirmed: a successful (accepted/completed) adapter receipt or an explicit human assertion. A rejected receipt is never proof.',
);
export type ExecutionProof = z.infer<typeof ExecutionProofSchema>;

/** Serializable description of a registered tool (GET /v1/tools). */
export const ToolDescriptorSchema = component(
  'ToolDescriptor',
  z.object({
    id: ToolIdSchema,
    version: z.number().int().min(1),
    title: z.string().min(1).max(200),
    description: z.string().min(1).max(2000),
    capability: AdapterCapabilitySchema,
    requiredScopes: z.array(ScopeSchema),
    sideEffect: SideEffectSchema,
    timeoutMs: z.number().int().min(100).max(900_000),
    retryClass: RetryClassSchema,
    automationTier: AutomationTierSchema,
    inputSchema: JsonObjectSchema.describe('JSON Schema (2020-12) of the tool input.'),
    resultSchema: JsonObjectSchema.describe('JSON Schema (2020-12) of ToolReceipt.result.'),
  }),
  'A registered tool as exposed to clients.',
);
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;

/**
 * Runtime tool definition (A-007). Lives in apps/api/src/tools; adapters implement `capability`.
 * `idempotencyKeyOf` must be deterministic in the input and the action (A-010): the same
 * action retried yields the same key, so an idempotent provider dedupes it.
 */
export interface ToolDef<I extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly description: string;
  readonly capability: AdapterCapability;
  readonly inputSchema: I;
  readonly resultSchema: R;
  readonly requiredScopes: readonly Scope[];
  readonly sideEffect: SideEffect;
  readonly timeoutMs: number;
  readonly retryClass: RetryClass;
  readonly automationTier: AutomationTier;
  /** Required unless sideEffect is none. Inputs: validated input + the action id. */
  readonly idempotencyKeyOf?: (input: z.infer<I>, actionId: string) => string;
}

/** Contract violations of a ToolDef (empty = valid). */
export const toolDefProblems = <I extends z.ZodType, R extends z.ZodType>(
  def: ToolDef<I, R>,
): readonly string[] => {
  const problems: string[] = [];
  if (!ToolIdSchema.safeParse(def.id).success) problems.push('id must be <capability>.<verb>');
  if (!def.id.startsWith(`${def.capability}.`)) problems.push('id must start with its capability');
  if (def.sideEffect !== 'none' && !def.idempotencyKeyOf) {
    problems.push('side-effecting tools need idempotencyKeyOf (A-010)');
  }
  if (def.sideEffect === 'non_idempotent' && def.retryClass === 'safe_retry') {
    problems.push('non_idempotent tools may not blindly retry (A-011)');
  }
  if (def.timeoutMs < 100 || def.timeoutMs > 900_000) problems.push('timeoutMs out of range');
  if (def.requiredScopes.length === 0 && def.sideEffect !== 'none') {
    problems.push('side-effecting tools must require at least one scope');
  }
  return problems;
};

/** Identity helper that throws on contract violations (use for every registry entry). */
export const defineTool = <I extends z.ZodType, R extends z.ZodType>(
  def: ToolDef<I, R>,
): ToolDef<I, R> => {
  const problems = toolDefProblems(def);
  if (problems.length > 0) throw new Error(`invalid tool ${def.id}: ${problems.join('; ')}`);
  return def;
};

export interface ToolCatalogueEntry {
  readonly toolId: string;
  readonly capability: AdapterCapability;
  readonly sideEffect: SideEffect;
  readonly defaultTier: AutomationTier;
  /** packages/tickets ActionType this replaces (null = new). */
  readonly legacyActionType: string | null;
}

/**
 * Initial tool list and classification (P-003), derived from packages/tickets ACTION_POLICY
 * (safe_auto → safe_auto/auto_notify, one_tap → approval, human_only → human_only) plus the
 * read-only lookups voice used locally. The tools workstream owns the definitions; policy
 * may only tighten these tiers.
 */
export const TOOL_CATALOGUE: readonly ToolCatalogueEntry[] = [
  t('comms.send_guest_message', 'non_idempotent', 'safe_auto', 'send_guest_message'),
  t('comms.share_self_help_tip', 'non_idempotent', 'safe_auto', 'share_self_help_tip'),
  t('comms.contact_owner', 'non_idempotent', 'human_only', 'contact_owner'),
  t('maintenance.create_work_order', 'idempotent', 'auto_notify', 'create_job'),
  t('maintenance.dispatch_field_ops', 'non_idempotent', 'approval', 'dispatch_field_ops'),
  t('maintenance.replace_equipment', 'idempotent', 'approval', 'replace_equipment'),
  t('maintenance.change_to_flat', 'idempotent', 'human_only', 'change_to_flat'),
  t('maintenance.get_work_order', 'none', 'safe_auto', null),
  t('vendor.book_technician', 'non_idempotent', 'approval', 'book_technician'),
  t('vendor.book_hotel', 'non_idempotent', 'approval', 'book_hotel'),
  t('locks.resend_access_code', 'non_idempotent', 'auto_notify', 'resend_access_code'),
  t('locks.send_backup_key_code', 'non_idempotent', 'approval', 'send_backup_key_code'),
  t('locks.release_backup_code', 'idempotent', 'approval', 'release_backup_code'),
  t('locks.remote_unlock', 'non_idempotent', 'approval', 'remote_unlock'),
  t('locks.get_lock_status', 'none', 'safe_auto', null),
  t('pms.approve_late_checkout', 'idempotent', 'approval', 'approve_late_checkout'),
  t('pms.approve_early_checkin', 'idempotent', 'approval', 'approve_early_checkin'),
  t('pms.extend_stay', 'idempotent', 'approval', 'extend_stay'),
  t('pms.relocate_guest', 'idempotent', 'approval', 'relocate_guest'),
  t('pms.block_calendar', 'idempotent', 'approval', 'block_calendar'),
  t('pms.cancel_reservation', 'idempotent', 'human_only', 'cancel_reservation'),
  t('pms.get_reservation', 'none', 'safe_auto', null),
  t('payments.offer_compensation', 'non_idempotent', 'approval', 'offer_compensation'),
  t('payments.refund', 'non_idempotent', 'human_only', 'refund'),
  t('web_search.search_public_web', 'none', 'safe_auto', null),
  t('web_search.inspect_public_page', 'none', 'safe_auto', null),
];

function t(
  toolId: string,
  sideEffect: SideEffect,
  defaultTier: AutomationTier,
  legacyActionType: string | null,
): ToolCatalogueEntry {
  const capability = toolId.split('.')[0] as AdapterCapability;
  return { toolId, capability, sideEffect, defaultTier, legacyActionType };
}

/** packages/tickets Tier → AutomationTier. */
export const LEGACY_TIER_MAPPING: Readonly<Record<string, AutomationTier>> = {
  safe_auto: 'safe_auto',
  one_tap: 'approval',
  human_only: 'human_only',
};
