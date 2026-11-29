import type { RuntimeScrubScope, SecretScrubber } from '../data/import/runtime-secrets.js';
import { detectSecretsInText } from '../data/import/scrub.js';
import type { Db } from '../db/client.js';

/** What a pattern-only scrub puts where an access secret was (no vault: nothing to point at). */
export const REDACTED_SECRET = '[code removed]';

/**
 * SEC-005 for live turns: access codes never enter stored text, events, logs or LLM context.
 * With the W1 scrubber (vault key configured) secrets become vault placeholders, matched also
 * against the tenant's known codes; without it the same context detectors replace them with
 * REDACTED_SECRET. Only the output of this function may be stored or interpreted.
 */
export const scrubTurnText = async (
  tx: Db,
  scrubber: SecretScrubber | null,
  tenantId: string,
  scope: RuntimeScrubScope,
  text: { readonly original: string; readonly translation: string | null },
): Promise<{ original: string; translation: string | null }> => {
  if (scrubber) {
    const out = await scrubber.scrub(tx, tenantId, scope, {
      original: text.original,
      translation: text.translation ?? '',
    });
    return {
      original: out.fields.original,
      translation: text.translation === null ? null : out.fields.translation,
    };
  }
  return {
    original: redact(text.original, scope.timeZone),
    translation: text.translation === null ? null : redact(text.translation, scope.timeZone),
  };
};

const redact = (text: string, timeZone: string | undefined): string => {
  const found = detectSecretsInText(text, timeZone ? { timeZone } : {});
  let out = text;
  for (const hit of [...found].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, hit.start)}${REDACTED_SECRET}${out.slice(hit.end)}`;
  }
  return out;
};
