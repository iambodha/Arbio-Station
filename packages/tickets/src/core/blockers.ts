import { z } from 'zod';
import { SubticketBlockerSchema } from '../domain/case.js';

export type SubticketBlocker = z.infer<typeof SubticketBlockerSchema>;

/**
 * The frozen SubticketStatusChanged payload has no `blockedBy` field (see
 * docs/specs/NEEDS-lane-A.md). Until it does, a move to `blocked` carries the blocker in a
 * fixed, human-readable prefix of `reason`, which evolve decodes:
 *
 *   blocked by owner_consent "cns-000000000001": Owner must agree in writing
 *
 * The ref is JSON-quoted, so names with spaces or quotes survive the round trip.
 */
const PATTERN = /^blocked by (subticket|action|owner_consent|external_party) ("(?:[^"\\]|\\.)*"): /;

export const encodeBlockReason = (blocker: SubticketBlocker, reason: string): string =>
  `blocked by ${blocker.kind} ${JSON.stringify(blocker.ref)}: ${reason}`;

export const decodeBlockReason = (
  reason: string,
): { readonly blocker: SubticketBlocker; readonly text: string } | null => {
  const m = PATTERN.exec(reason);
  if (!m?.[1] || !m[2]) return null;
  const ref = z.string().safeParse(JSON.parse(m[2]));
  const blocker = SubticketBlockerSchema.safeParse({ kind: m[1], ref: ref.data });
  return blocker.success ? { blocker: blocker.data, text: reason.slice(m[0].length) } : null;
};

export const sameBlocker = (a: SubticketBlocker | null, b: SubticketBlocker | null): boolean =>
  a !== null && b !== null && a.kind === b.kind && a.ref === b.ref;
