import type { CoverageGap, Participant, ProviderHealth, Role, SessionSnapshot, TranscriptItem } from '@arbio-station/voice-contracts';
import { LIMITS } from './limits';
import type { SessionRecord, TranscriptRecord } from './records';

/** Per-recipient transcript visibility. Operator-only notices never reach guest or human views. */
export function transcriptVisibleTo(item: Pick<TranscriptItem, 'recipient'>, role: Role): boolean {
  if (role === 'operator') return true;
  if (role === 'human') return item.recipient !== 'operator';
  return item.recipient === undefined || item.recipient === 'guest';
}

export function toPublicItem(item: TranscriptRecord): TranscriptItem {
  const { versionAt: _versionAt, supersededBy: _supersededBy, ...rest } = item;
  return rest;
}

const GUEST_GAP_REASON = 'Transcript coverage incomplete for this interval.';

function viewGap(gap: CoverageGap, role: Role): CoverageGap {
  if (role !== 'guest') return { ...gap };
  const view: CoverageGap = { id: gap.id, startedAt: gap.startedAt, reason: GUEST_GAP_REASON };
  if (gap.endedAt) view.endedAt = gap.endedAt;
  return view;
}

function viewProvider(health: ProviderHealth, role: Role): ProviderHealth {
  if (role !== 'guest') return { ...health };
  return { id: health.id, label: health.label, configured: health.configured, state: health.state };
}

/** Builds the role-filtered snapshot. Private guidance is never part of any snapshot. */
export function buildSnapshot(record: SessionRecord, role: Role, providers: ProviderHealth[], demo: boolean): SessionSnapshot {
  const transcript = record.transcript
    .filter(item => !item.supersededBy && transcriptVisibleTo(item, role))
    .slice(-LIMITS.maxSnapshotTranscript)
    .map(toPublicItem);
  const participants: Participant[] = record.participants
    .filter(p => p.connected)
    .map(p => ({ id: p.id, role: p.role, language: p.language, joinedAt: p.joinedAt, muted: p.muted }));
  return {
    id: record.id, unitId: record.unitId,
    ...(record.reservationId ? { reservationId: record.reservationId } : {}),
    createdAt: record.createdAt, status: record.status,
    mode: record.mode, modeEpoch: record.modeEpoch, version: record.version,
    language: record.language, humanLanguage: record.humanLanguage, transport: record.transport,
    participants, transcript,
    cards: record.cards.map(card => ({
      ...card,
      sourceIds: [...card.sourceIds],
      ...(card.items ? { items: [...card.items] } : {})
    })),
    gaps: record.gaps.map(gap => viewGap(gap, role)), providers: providers.map(p => viewProvider(p, role)), demo
  };
}
