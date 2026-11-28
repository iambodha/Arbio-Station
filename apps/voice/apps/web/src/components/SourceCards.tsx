import type { ScreenCard, ScreenCardCategory } from '@arbio-station/voice-contracts';
import {
  Bell,
  Calendar,
  CheckCircle2,
  CircleAlert,
  CloudSun,
  Compass,
  ExternalLink,
  FileText,
  Info,
  MapPin,
  Sparkles,
  Train
} from 'lucide-react';

const CATEGORY_LABELS: Record<ScreenCardCategory, string> = {
  weather: 'Live Weather',
  places: 'Local Picks',
  events: "What's On",
  transit: 'Transit',
  practical: 'Local Info',
  itinerary: 'Mini-Plan',
  action: 'Robot Action',
  house: 'Apartment'
};

function CardIcon({ kind, category }: { kind: ScreenCard['kind']; category?: ScreenCardCategory }) {
  if (category === 'weather') return <CloudSun aria-hidden="true" size={18} />;
  if (category === 'places') return <MapPin aria-hidden="true" size={18} />;
  if (category === 'events') return <Calendar aria-hidden="true" size={18} />;
  if (category === 'transit') return <Train aria-hidden="true" size={18} />;
  if (category === 'itinerary') return <Sparkles aria-hidden="true" size={18} />;
  if (category === 'action') return <CheckCircle2 aria-hidden="true" size={18} />;
  if (category === 'practical') return <Compass aria-hidden="true" size={18} />;
  if (kind === 'warning') return <CircleAlert aria-hidden="true" size={18} />;
  if (kind === 'notification') return <Bell aria-hidden="true" size={18} />;
  if (kind === 'source') return <FileText aria-hidden="true" size={18} />;
  return <Info aria-hidden="true" size={18} />;
}

function safeExternalHref(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function SourceCards({ cards, compact = false }: { cards: ScreenCard[]; compact?: boolean }) {
  if (cards.length === 0) return null;
  const ordered = [...cards].reverse().slice(0, compact ? 4 : 6);
  return (
    <section className={compact ? 'source-strip compact' : 'source-strip'} aria-label="Companion and source cards">
      {ordered.map((card) => {
        const href = safeExternalHref(card.url);
        return (
          <article
            key={card.id}
            className={`source-card source-card-${card.kind}${card.category ? ` source-card-cat-${card.category}` : ''}`}
          >
            <div className="source-card-heading">
              <CardIcon kind={card.kind} category={card.category} />
              <h3>{card.title}</h3>
              {card.category ? (
                <span className={`concierge-badge concierge-badge-${card.category}`}>
                  {CATEGORY_LABELS[card.category]}
                </span>
              ) : null}
              {card.simulated ? <span className="demo-badge">demo</span> : null}
            </div>
            <p>{card.body}</p>
            {card.items && card.items.length > 0 ? (
              <ul className="source-card-items">
                {card.items.map((item, idx) => (
                  <li key={`${card.id}-item-${idx}`}>{item}</li>
                ))}
              </ul>
            ) : null}
            <div className="source-card-footer">
              {card.sourceIds.length > 0 ? (
                <span className="source-count">
                  Grounded in {card.sourceIds.length} {card.category && card.category !== 'house' ? 'live' : 'approved'} source
                  {card.sourceIds.length === 1 ? '' : 's'}
                </span>
              ) : null}
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="source-card-link"
                >
                  Open source <ExternalLink aria-hidden="true" size={13} />
                </a>
              ) : null}
            </div>
          </article>
        );
      })}
    </section>
  );
}
