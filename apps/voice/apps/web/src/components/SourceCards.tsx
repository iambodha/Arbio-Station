import type { ScreenCard } from '@arbio-station/contracts';
import { CircleAlert, FileText, Info, Bell } from 'lucide-react';

function CardIcon({ kind }: { kind: ScreenCard['kind'] }) {
  if (kind === 'warning') return <CircleAlert aria-hidden="true" size={18} />;
  if (kind === 'notification') return <Bell aria-hidden="true" size={18} />;
  if (kind === 'source') return <FileText aria-hidden="true" size={18} />;
  return <Info aria-hidden="true" size={18} />;
}

export function SourceCards({ cards, compact = false }: { cards: ScreenCard[]; compact?: boolean }) {
  if (cards.length === 0) return null;
  return (
    <section className={compact ? 'source-strip compact' : 'source-strip'} aria-label="Answer and source cards">
      {cards.slice(0, compact ? 2 : 6).map((card) => (
        <article key={card.id} className={`source-card source-card-${card.kind}`}>
          <div className="source-card-heading">
            <CardIcon kind={card.kind} />
            <h3>{card.title}</h3>
            {card.simulated ? <span className="demo-badge">demo</span> : null}
          </div>
          <p>{card.body}</p>
          {card.sourceIds.length > 0 ? <p className="source-count">Grounded in {card.sourceIds.length} approved source{card.sourceIds.length === 1 ? '' : 's'}</p> : null}
        </article>
      ))}
    </section>
  );
}
