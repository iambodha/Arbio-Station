import { useT } from '../i18n/i18n';

const ITEMS = [1, 2, 3, 4, 5, 6] as const;

export default function Roadmap() {
  const t = useT();
  return (
    <div className="flex flex-col gap-8">
      <h1 className="ark-t-display-40">{t('more.roadmap.title')}</h1>
      <p className="text-[var(--ark-text-subtle)]">{t('more.roadmap.intro')}</p>
      <ol className="flex flex-col">
        {ITEMS.map((n) => (
          <li key={n} className="flex flex-col gap-2 border-t border-[var(--ark-divider)] py-6 last:border-b">
            <h2 className="ark-t-display-20">{t(`more.roadmap.${n}.title`)}</h2>
            <p className="text-[var(--ark-text-subtle)]">{t(`more.roadmap.${n}.body`)}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
