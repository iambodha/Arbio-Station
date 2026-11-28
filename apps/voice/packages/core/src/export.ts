import type { CoverageGap, Guidance, ProviderHealth, Role, ScreenCard, TranscriptItem } from '@arbio-station/voice-contracts';
import type { ProviderPort } from './ports';
import type { SessionEvent, SessionRecord } from './records';
import { toPublicItem, transcriptVisibleTo } from './views';

export interface SessionExport {
  format: 'arbio-station.session-export';
  formatVersion: 1;
  exportedAt: string;
  exportedFor: Role;
  session: {
    id: string; unitId: string; reservationId?: string; createdAt: string; endedAt?: string; status: 'active' | 'ended';
    mode: SessionRecord['mode']; modeEpoch: number; version: number; language: string; humanLanguage: string;
    transport: 'local' | 'vonage'; requestedTransport: 'local' | 'vonage'; demo: boolean;
  };
  participants: { id: string; role: Role; language: string; joinedAt: string; leftAt?: string; connected: boolean; muted: boolean }[];
  /** Every revision, including superseded evidence. */
  transcriptRevisions: (TranscriptItem & { supersededBy?: string })[];
  /** Current view: ids of items not superseded. */
  currentTranscriptIds: string[];
  guidance: Guidance[];
  cards: ScreenCard[];
  gaps: CoverageGap[];
  events: SessionEvent[];
  providers: { health: ProviderHealth[]; configured: ProviderPort['capabilities']; note: string };
  coverage: { complete: boolean; reasons: string[]; storageLimited: boolean; finalised: boolean };
}

/**
 * Observable evidence export. Contains no capability tokens or token digests and no provider
 * secrets; provider state is configuration presence plus observed runtime health only.
 */
export function buildExport(record: SessionRecord, role: Role, health: ProviderHealth[], capabilities: ProviderPort['capabilities'], demo: boolean, now: string): SessionExport {
  const visible = record.transcript.filter(item => transcriptVisibleTo(item, role));
  const reasons: string[] = [];
  if (record.gaps.length > 0) reasons.push(`${record.gaps.length} known coverage gap(s).`);
  if (!capabilities.transcription) reasons.push('Original transcription not configured; speech audio was not transcribed.');
  if (record.storageLimited) reasons.push('Storage bound reached; some records were not kept.');
  if (record.status !== 'ended') reasons.push('Session still active; export is a point-in-time view.');
  if (visible.some(item => !item.final)) reasons.push('Some items were not finalised.');
  if (visible.some(item => (item.kind === 'assistant' || item.kind === 'translation') && item.delivery !== 'rendered')) {
    reasons.push('Some generated output has no client playback confirmation.');
  }
  const session: SessionExport['session'] = {
    id: record.id, unitId: record.unitId, ...(record.reservationId ? { reservationId: record.reservationId } : {}),
    createdAt: record.createdAt, status: record.status, mode: record.mode,
    modeEpoch: record.modeEpoch, version: record.version, language: record.language, humanLanguage: record.humanLanguage,
    transport: record.transport, requestedTransport: record.requestedTransport, demo
  };
  if (record.endedAt) session.endedAt = record.endedAt;
  return {
    format: 'arbio-station.session-export', formatVersion: 1, exportedAt: now, exportedFor: role, session,
    participants: record.participants.map(p => {
      const entry: SessionExport['participants'][number] = { id: p.id, role: p.role, language: p.language, joinedAt: p.joinedAt, connected: p.connected, muted: p.muted };
      if (p.leftAt) entry.leftAt = p.leftAt;
      return entry;
    }),
    transcriptRevisions: visible.map(item => {
      const publicItem: TranscriptItem & { supersededBy?: string } = toPublicItem(item);
      if (item.supersededBy) publicItem.supersededBy = item.supersededBy;
      return publicItem;
    }),
    currentTranscriptIds: visible.filter(item => !item.supersededBy).map(item => item.id),
    guidance: record.guidance.map(g => ({ ...g })),
    cards: record.cards.map(c => ({ ...c })),
    gaps: record.gaps.map(g => ({ ...g })),
    events: record.events.map(e => ({ ...e })),
    providers: {
      health: health.map(h => ({ ...h })),
      configured: { ...capabilities },
      note: 'configured means credentials are present; it does not mean live API access was validated.'
    },
    coverage: { complete: reasons.length === 0, reasons, storageLimited: record.storageLimited, finalised: record.status === 'ended' }
  };
}
