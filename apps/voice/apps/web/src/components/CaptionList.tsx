import { useMemo } from 'react';
import type { TranscriptItem } from '@arbio-station/voice-protocol';
import { buildCaptionRows } from '@arbio-station/voice-client/lib/sessionReducer';

function formatTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'unknown time';
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date);
}

function deliveryLabel(delivery: TranscriptItem['delivery'], evidenceMode: boolean): string | null {
  if (!evidenceMode) {
    if (delivery === 'partial') return 'playback observed; completeness unknown';
    if (delivery === 'interrupted') return 'interrupted';
    if (delivery === 'unknown') return 'playback unknown';
    return null;
  }
  if (delivery === 'received') return 'received';
  if (delivery === 'generated') return 'generated; not playback evidence';
  if (delivery === 'queued') return 'queued for playback';
  if (delivery === 'rendered') return 'rendered by recipient client';
  if (delivery === 'partial') return 'playback observed; completeness unknown';
  if (delivery === 'interrupted') return 'interrupted';
  return 'playback unknown';
}

export function CaptionList({
  items,
  includeSuperseded = false,
  compact = false,
  showDeliveryEvidence = false,
  announceFinals = true,
  emptyMessage = 'No captions yet. Speech and typed input will appear here when the session receives them.'
}: {
  items: TranscriptItem[];
  includeSuperseded?: boolean;
  compact?: boolean;
  showDeliveryEvidence?: boolean;
  announceFinals?: boolean;
  emptyMessage?: string;
}) {
  const rows = useMemo(() => buildCaptionRows(items, includeSuperseded), [items, includeSuperseded]);
  const liveAnnouncement = useMemo(() => {
    // Streaming partials can rewrite many times per second. Screen readers receive only
    // the latest current final row; the visible list below remains free to update live.
    const row = [...rows].reverse().find((candidate) => candidate.final && !candidate.superseded);
    return row ? { id: row.id, text: `${row.speaker}: ${row.text}` } : null;
  }, [rows]);

  return (
    <>
      {rows.length === 0 ? (
        <div className="empty-state">{emptyMessage}</div>
      ) : (
        <ol className={`caption-list${compact ? ' compact' : ''}`} aria-label="Conversation captions">
          {rows.map((row) => {
            const delivery = deliveryLabel(row.delivery, showDeliveryEvidence);
            return (
              <li key={row.id} className={`caption-row kind-${row.kind}${row.superseded ? ' superseded' : ''}`}>
                <div className="caption-meta">
                  <span className="caption-speaker">{row.speaker}</span>
                  <span className={`caption-kind kind-label-${row.kind}`}>{row.kindLabel}</span>
                  <span className="caption-language">{row.language.toUpperCase()}</span>
                  <time dateTime={row.timestamp}>{formatTime(row.timestamp)}</time>
                  {!row.final ? <span className="caption-interim">interim</span> : null}
                  {row.superseded ? <span className="caption-superseded">superseded by a correction</span> : null}
                </div>
                <p>{row.text}</p>
                {delivery || row.revision > 0 ? (
                  <div className="caption-evidence">
                    {delivery ? <span>{delivery}</span> : null}
                    {row.revision > 0 ? <span>revision {row.revision}</span> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {announceFinals ? (
        <div className="visually-hidden" aria-live="polite" aria-atomic="true">
          {liveAnnouncement ? <span key={liveAnnouncement.id}>{liveAnnouncement.text}</span> : null}
        </div>
      ) : null}
    </>
  );
}
