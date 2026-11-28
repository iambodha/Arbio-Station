import { RefreshCw, Shield } from 'lucide-react';
import type { Guidance, SessionSnapshot } from '@arbio-station/voice-protocol';
import { guidanceStalenessReason } from '@arbio-station/voice-client/lib/sessionReducer';

export function GuidancePanel({
  guidance,
  snapshot,
  onRefresh
}: {
  guidance: Guidance[];
  snapshot: SessionSnapshot | null;
  onRefresh: () => Promise<void>;
}) {
  return (
    <section className="panel private-panel" aria-labelledby="private-guidance-title">
      <div className="panel-heading">
        <div>
          <h2 id="private-guidance-title">Private guidance</h2>
          <p className="muted-text">Visible only to human support and the restricted inspector. It is never shown as guest speech.</p>
        </div>
        <button type="button" className="icon-button" onClick={() => void onRefresh()} aria-label="Refresh private guidance">
          <RefreshCw aria-hidden="true" size={17} />
        </button>
      </div>
      {guidance.length === 0 ? (
        <div className="empty-state small">No private guidance has been received.</div>
      ) : (
        <ol className="guidance-list">
          {[...guidance].reverse().map((item) => {
            const staleReason = snapshot ? guidanceStalenessReason(item, snapshot) : null;
            return (
              <li key={item.id} className={staleReason ? 'guidance-row stale' : 'guidance-row'}>
                <div className="guidance-meta">
                  <Shield aria-hidden="true" size={15} />
                  <span>{item.action}</span>
                  <span>{item.status}</span>
                  {staleReason ? <span className="status-text warning">{staleReason}; do not use</span> : null}
                </div>
                <p>{item.text}</p>
                {item.uncertainties.length > 0 ? (
                  <div className="uncertainty-block">
                    <strong>Uncertainty</strong>
                    <ul>
                      {item.uncertainties.map((uncertainty, index) => <li key={`${index}:${uncertainty}`}>{uncertainty}</li>)}
                    </ul>
                  </div>
                ) : null}
                {item.sourceIds.length > 0 ? <p className="source-count">Sources: {item.sourceIds.length} referenced</p> : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
