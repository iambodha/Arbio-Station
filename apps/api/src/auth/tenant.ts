import { type TenantId, TenantIdSchema } from '@arbio-station/contracts';

/**
 * The data pack's tenant (W1's scheme: `ten_` + the 32 hex digits of the pack's organisationId,
 * data/import/ids.ts tenantIdFromOrganisationId). Staff from the demo/dev seeds and guest links
 * of the pack's reservations belong to it, and system jobs run in it until jobs carry their
 * own tenant. Request handlers never use it: a request's tenant comes from its credential.
 */
export const PACK_TENANT_ID: TenantId = 'ten_7f3c2a105b8e4c619d2f0a1b2c3d4e5f';

/** A stored/claimed tenant id, or null when it is missing or malformed (callers fail closed). */
export const tenantIdOf = (raw: unknown): TenantId | null => {
  const parsed = TenantIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
};
