import type { loadArbioPack } from '@arbio-station/tickets';

/**
 * The validated pack type. `packages/tickets` exports `loadArbioPack` (Zod-validated with
 * `data/schemas.ts` PACK_FILES) but not the `ArbioPack` type itself, so it is derived here.
 */
export type ArbioPack = Awaited<ReturnType<typeof loadArbioPack>>;
export type UnitRecord = ArbioPack['units'][number];
export type PropertyLayerRecord = ArbioPack['propertyLayers'][number];
export type ReservationRecord = ArbioPack['reservations'][number];
export type ConversationRecord = ArbioPack['conversations'][number];
export type KnowledgeRecord = ArbioPack['knowledge'][number];
export type PersonRecord = ArbioPack['people'][number];
export type JobRecord = ArbioPack['jobs'][number];
export type EmailRecord = ArbioPack['emails'][number];
export type SituationRecord = ArbioPack['situations'][number];
export type SmartLockDevice = ArbioPack['smartLocks']['devices'][number];
export type AccessCodeRecord = ArbioPack['smartLocks']['accessCodes'][number];
