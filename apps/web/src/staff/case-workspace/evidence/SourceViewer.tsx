import { useEffect, useRef, useState } from 'react';
import { ErrorState } from '../../../ui/ErrorState';
import { Loading } from '../../../ui/Loading';
import { getClient } from '../../client';
import type { SourceRecord } from '../../types';

const fmt = (iso: string) => { const d = new Date(iso); return Number.isNaN(+d) ? iso : new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(d); };

/** Modal source record. `relevance` is the card's "0.93 · reason" line, which the record itself doesn't carry. */
export function SourceViewer({ sourceId, onClose, relevance }: { sourceId: string; onClose: () => void; relevance?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [rec, setRec] = useState<SourceRecord | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // No close() in cleanup: StrictMode's remount would fire a stale `close` event and dismiss the viewer.
  }, []);

  useEffect(() => {
    let live = true;
    setRec(null);
    setFailed(false);
    getClient().getSource(sourceId).then((r) => live && setRec(r), () => live && setFailed(true));
    return () => { live = false; };
  }, [sourceId, attempt]);

  return (
    <dialog
      ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}
      aria-label={rec?.title ?? 'Source'}
      className="m-auto w-[min(620px,92vw)] rounded-[14px] border-0 bg-[var(--ark-background)] p-0 text-[var(--ark-text-default)] shadow-[0_20px_60px_rgba(0,0,0,.3)] backdrop:bg-black/35"
    >
      <div className="flex items-center justify-between border-b border-[var(--ark-divider)] px-[18px] py-3">
        <b className="ark-t-display-14">{rec ? rec.title : "Source"}</b>
        <button type="button" aria-label="Close source" onClick={() => ref.current?.close()}
          className="cursor-pointer rounded px-2 py-1 focus-visible:outline-2 focus-visible:outline-[var(--ark-text-default)]">✕</button>
      </div>
      {failed ? <ErrorState message="Couldn't load this source." onRetry={() => setAttempt((n) => n + 1)} />
        : !rec ? <Loading label="Loading source…" />
        : (
          <>
            <dl className="m-0 grid grid-cols-[120px_1fr] gap-x-2.5 gap-y-1 bg-[var(--ark-background-tint)] px-[18px] py-3 text-[12px]">
              <dt className="text-[var(--ark-text-subtle)]">Source</dt><dd className="m-0">{rec.origin}</dd>
              <dt className="text-[var(--ark-text-subtle)]">Recorded</dt><dd className="m-0">{fmt(rec.recordedAt)}</dd>
              {relevance && <><dt className="text-[var(--ark-text-subtle)]">Relevance</dt><dd className="m-0">{relevance}</dd></>}
              <dt className="text-[var(--ark-text-subtle)]">Visibility</dt><dd className="m-0">{rec.visibility === 'staff' ? 'staff only' : 'internal'}</dd>
            </dl>
            <div className="whitespace-pre-wrap px-[18px] py-4 text-[13px] leading-[1.5]">{rec.body}</div>
          </>
        )}
    </dialog>
  );
}
