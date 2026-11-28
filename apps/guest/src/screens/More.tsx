import { Link } from 'react-router';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';

const LINKS = [
  ['stay', 'more.stay'],
  ['history', 'more.history'],
  ['device', 'more.device'],
  ['settings', 'more.settings'],
  ['roadmap', 'more.roadmap.title'],
] as const;

export default function More() {
  const t = useT();
  const { reservationId } = useStay();
  return (
    <div className="flex flex-col gap-8">
      <h1 className="ark-t-display-40">{t('more.title')}</h1>
      <nav aria-label={t('more.title')} className="flex flex-col">
        {LINKS.map(([path, key]) => (
          <Link
            key={path} to={`/s/${reservationId}/${path}`}
            className="ark-focusable ark-t-display-24 flex items-center justify-between border-t border-[var(--ark-divider)] py-5 last:border-b"
          >
            {t(key)}<span aria-hidden className="text-[var(--ark-text-subtle)]">→</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
