import type { DecisionCard } from '@arbio-station/tickets';
import type { AgentCard, BasedOnKind } from '../agent/api';
import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/i18n';

/** One plain sentence: what Station suggests. Falls back to the v1 card title. */
export const headlineOf = (c: AgentCard): string => c.headline?.trim() || c.title;

/** One plain line: why. Falls back to the first reason, then the summary. */
export const whyOf = (c: AgentCard): string => c.why?.trim() || c.reasons[0]?.text || c.summary;

const FILE_KIND: Record<string, BasedOnKind> = {
  'units.json': 'unit',
  'properties.json': 'unit',
  'reservations.json': 'reservation',
  'conversations.json': 'conversation',
  'emails.json': 'conversation',
  'knowledge.json': 'knowledge',
  'situations.json': 'knowledge',
  'cleaning_and_repairs.json': 'job',
  'smart_locks.json': 'other',
  'people.json': 'other',
  'HOW_WE_WORK.md': 'rule',
  config: 'rule',
};

const KIND_KEY: Record<BasedOnKind, MessageKey> = {
  unit: 'based.unit',
  reservation: 'based.reservation',
  conversation: 'based.conversation',
  rule: 'based.rule',
  job: 'based.job',
  knowledge: 'based.knowledge',
  occupancy: 'based.occupancy',
  other: 'based.other',
};

/** Readable "Based on" chips, never file names or ids. */
export function basedOnOf(t: T, c: AgentCard): { kind: BasedOnKind; label: string }[] {
  if (c.basedOn && c.basedOn.length > 0) return c.basedOn.map((b) => ({ kind: b.kind, label: b.label }));
  const kinds = new Set<BasedOnKind>();
  for (const r of c.reasons) for (const s of r.sources) {
    const k = FILE_KIND[s.file];
    if (k) kinds.add(k);
  }
  return [...kinds].filter((k) => k !== 'other').map((k) => ({ kind: k, label: t(KIND_KEY[k]) }));
}

/** The alternatives as plain sentences (optionLabels.plain when the API sends it). */
export function alternativesOf(c: AgentCard): { id: string; text: string }[] {
  const plain = new Map((c.optionLabels ?? []).map((o) => [o.id, o.plain || o.label]));
  return c.alternatives.map((a) => ({ id: a.id, text: plain.get(a.id) ?? a.label }));
}

export function suggestedByOf(t: T, c: AgentCard): string {
  if (c.suggestedBy?.kind === 'ai') return t('card.byAi');
  if (c.suggestedBy?.kind === 'rules') return t('card.byRules');
  return t('card.byStation');
}

/** "One tap" cards can go in a batch confirm; others need a closer look. */
export const isOneTap = (c: DecisionCard): boolean => c.recommended.tier === 'one_tap' || c.recommended.tier === 'safe_auto';
