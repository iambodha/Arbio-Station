import { z } from 'zod';
import type { Guidance, ScreenCard, SourceReference, SupervisorResult } from '@arbio-station/voice-contracts';
import { randomId } from './capabilities';
import { LIMITS } from './limits';
import type { SessionRecord } from './records';

const boundedId = z.string().min(1).max(100);

/** Trust boundary for supervisor/LLM output. Unknown keys are stripped; LLM cannot grant disclosure. */
export const supervisorResultSchema = z.object({
  action: z.enum(['answer', 'clarify', 'conflict', 'wait']),
  text: z.string().max(LIMITS.maxGuidanceText),
  sourceIds: z.array(boundedId).max(LIMITS.maxSourceIdsPerItem),
  uncertainties: z.array(z.string().max(500)).max(LIMITS.maxUncertainties),
  screenCard: z.object({
    id: z.string().max(100).optional(),
    kind: z.enum(['instruction', 'source', 'notification', 'warning']),
    title: z.string().min(1).max(120),
    body: z.string().max(1_000),
    sourceIds: z.array(boundedId).max(LIMITS.maxSourceIdsPerItem)
  }).optional()
});

export interface GuidanceRequest {
  sessionId: string;
  basedOnVersion: number;
  modeEpoch: number;
  role: 'guest' | 'human';
  triggerItemId?: string;
  sources: SourceReference[];
}

export interface GateDecision {
  guidance: Guidance;
  /**
   * True only when every cited source permits speech (trusted repository metadata), or nothing
   * was cited and no non-speakable source was supplied. This gates the *voice model* channel;
   * guidance text itself is private and is never copied verbatim to the guest.
   */
  speakable: boolean;
  /** Cited sources that permit speech; the only material a guest-facing fallback may quote. */
  speakableSources: SourceReference[];
  /**
   * Public screen card, only when every card source and every guidance-cited source permits
   * display; its text comes from trusted source titles/excerpts when the supervisor saw any
   * non-displayable material.
   */
  card?: ScreenCard;
  /** What the voice model may receive (present only when `speakable`); see `gateGuidance`. */
  voiceGuidance?: Guidance;
}

export const GUIDANCE_NEWER_SPEECH = 'newer guest speech arrived';

function discarded(base: Omit<Guidance, 'status'>, reason: string): GateDecision {
  return { guidance: { ...base, status: 'discarded', discardReason: reason }, speakable: false, speakableSources: [] };
}

/**
 * Validates an asynchronous supervisor result against the session's *current* state.
 * Conservative whole-request invalidation: a correction that supersedes evidence the
 * request was based on discards the result; unrelated later turns do not.
 */
export function gateGuidance(record: SessionRecord, request: GuidanceRequest, raw: unknown, options: { simulated: boolean; now: string }): GateDecision {
  const parsed = supervisorResultSchema.safeParse(raw);
  const base: Omit<Guidance, 'status'> = {
    id: randomId('gdn'), sessionId: record.id, basedOnVersion: request.basedOnVersion, modeEpoch: request.modeEpoch,
    action: parsed.success ? parsed.data.action : 'wait', text: parsed.success ? parsed.data.text : '',
    sourceIds: [], uncertainties: parsed.success ? parsed.data.uncertainties : [], createdAt: options.now
  };
  if (!parsed.success) return discarded(base, 'invalid supervisor output');
  const result: SupervisorResult = parsed.data as SupervisorResult;
  if (record.status !== 'active') return discarded(base, 'session ended');
  if (record.id !== request.sessionId) return discarded(base, 'session mismatch');
  if (record.modeEpoch !== request.modeEpoch) return discarded(base, 'stale mode epoch');
  // Ordinary spoken corrections ("actually, just the shower") carry no `supersedes` link, so any
  // later guest original or partial conservatively invalidates the result; the coalesced run for
  // the newest speech then produces current guidance.
  if (record.transcript.some(item => item.role === 'guest' && item.kind === 'original' && item.versionAt > request.basedOnVersion)) {
    return discarded(base, GUIDANCE_NEWER_SPEECH);
  }

  const byId = new Map(record.transcript.map(item => [item.id, item]));
  if (request.triggerItemId && byId.get(request.triggerItemId)?.supersededBy) return discarded(base, 'trigger superseded by correction');
  const invalidated = record.transcript.some(item => {
    if (!item.supersedes || item.versionAt <= request.basedOnVersion) return false;
    const original = byId.get(item.supersedes);
    return original !== undefined && original.versionAt <= request.basedOnVersion;
  });
  if (invalidated) return discarded(base, 'superseded by correction');
  const newer = record.guidance.some(g => g.status === 'applied' && g.basedOnVersion > request.basedOnVersion && g.modeEpoch === request.modeEpoch);
  if (newer) return discarded(base, 'superseded by newer guidance');

  const sources = new Map(request.sources.filter(s => s.unitId === record.unitId).map(s => [s.id, s]));
  const cited = [...new Set(result.sourceIds)];
  if (cited.some(id => !sources.has(id))) return discarded(base, 'unresolved or out-of-scope source');
  if (result.action === 'answer' && cited.length === 0) return discarded(base, 'answer without evidence');
  const citedSources = cited.map(id => sources.get(id)!);
  // Speakability is decided only from trusted repository metadata. Guidance citing nothing is
  // speakable only if the supervisor saw no non-speakable material it could have paraphrased.
  const speakable = cited.length > 0
    ? citedSources.every(s => s.maySpeak)
    : request.sources.every(s => s.maySpeak);

  // Metadata checks on cited IDs cannot prove the provenance of freeform model text: a supervisor
  // that saw private material may paraphrase it while citing only public sources (finding 17).
  // Whenever such material was in its input, guest-facing text is rebuilt from trusted excerpts.
  const sawUnspeakable = request.sources.some(s => !s.maySpeak);
  const sawUndisplayable = request.sources.some(s => !s.mayDisplay);

  let card: ScreenCard | undefined;
  const proposed = result.screenCard;
  if (proposed) {
    const cardIds = [...new Set(proposed.sourceIds)];
    // The card may draw on anything the guidance cites, so every cited source must permit
    // display too — not only the IDs left on the card (a provider may strip private card IDs).
    const displayable = cardIds.length > 0
      && cardIds.every(id => sources.get(id)?.mayDisplay === true)
      && citedSources.every(s => s.mayDisplay);
    if (displayable) {
      const cardSources = cardIds.map(id => sources.get(id)!);
      const { title, body } = sawUndisplayable ? trustedCardText(cardSources) : { title: proposed.title, body: proposed.body };
      card = { id: randomId('card'), kind: proposed.kind, title, body, sourceIds: cardIds };
      if (options.simulated) card.simulated = true;
    }
  }

  const guidance: Guidance = { ...base, sourceIds: cited, status: 'applied' };
  if (card) guidance.screenCard = card;
  const speakableSources = citedSources.filter(s => s.maySpeak);
  const decision: GateDecision = { guidance, speakable, speakableSources };
  if (card) decision.card = card;
  if (speakable) {
    // Private freeform guidance stays with staff (`guidance`); the voice gets it only when the
    // supervisor saw nothing private, otherwise a directive built from approved excerpts alone.
    decision.voiceGuidance = !sawUnspeakable ? guidance : { ...guidance, text: trustedDirective(result.action, speakableSources), uncertainties: [] };
  }
  return decision;
}

const oneLine = (value: string, max: number): string => value.replace(/\s+/g, ' ').trim().slice(0, max);

function trustedCardText(cardSources: SourceReference[]): { title: string; body: string } {
  const title = oneLine(cardSources[0]?.title ?? 'House information', 120) || 'House information';
  const body = oneLine(cardSources.map(s => s.excerpt).filter(Boolean).join(' · '), 1_000);
  return { title, body };
}

function trustedDirective(action: Guidance['action'], speakableSources: SourceReference[]): string {
  if (speakableSources.length === 0 || action !== 'answer') {
    return action === 'clarify'
      ? 'Ask the guest one short clarifying question about their request. Do not state apartment facts.'
      : 'Acknowledge the guest and keep listening. Do not state apartment facts that are not in approved house information.';
  }
  const quoted = speakableSources.slice(0, 3).map(s => `"${oneLine(s.excerpt, 400)}" (${oneLine(s.title, 80)})`).join('; ');
  return oneLine(`Answer only from this approved house information, in the guest's language: ${quoted}. Do not add other apartment facts.`, LIMITS.maxGuidanceText);
}
