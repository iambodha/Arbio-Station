import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { getLocale, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Divider } from '../ui/Divider';
import { renderInlineMarkdown } from '../ui/InlineMarkdown';
import { TextLink } from '../ui/TextLink';
import { buildSections, paragraphs, searchGuide } from './guide/sections';

const SUB = 'text-[var(--ark-text-subtle)]';

/** The house guide: GuestStay.houseRules and GuestStay.guide (server text), with search. */
export default function Guide() {
  const t = useT();
  const { stay, base } = useStay();
  const { hash } = useLocation();
  const [q, setQ] = useState('');
  const locale = getLocale();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the locale re-translates section titles
  const sections = useMemo(() => buildSections(stay, t), [stay, t, locale]);
  const shown = searchGuide(sections, q);

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [hash]);

  return (
    <div className="flex flex-col gap-10">
      <h1 className="ark-t-display-40">{t('guide.title')}</h1>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label={t('guide.search.label')}
        placeholder={t('guide.search.placeholder')}
        className="ark-focusable ark-t-display-18 w-full border-0 border-b border-[var(--ark-divider-strong)] bg-transparent py-2 placeholder:text-[var(--ark-text-subtle)]"
      />
      {shown.length === 0 && (
        <p className={SUB}>
          {t(q.trim() ? 'guide.empty' : 'guide.nothing')} <TextLink to={`${base}/station`}>{t('guide.empty.link')}</TextLink>
        </p>
      )}
      {shown.map((s) => (
        <section key={s.id} id={s.id} className="flex scroll-mt-20 flex-col gap-4">
          <Divider />
          <h2 className="ark-t-display-24">{renderInlineMarkdown(s.title)}</h2>
          <div className="ark-t-display-16 flex flex-col gap-4">
            {s.items.map((i) => (
              <div key={i.id} className="flex flex-col gap-1">
                {i.title && <p>{renderInlineMarkdown(i.title)}</p>}
                {paragraphs(i.body).map((b, n) =>
                  b.kind === 'p' ? (
                    <p key={`${n}:${b.text}`} className={i.title ? SUB : ''}>
                      {renderInlineMarkdown(b.text)}
                    </p>
                  ) : (
                    <p key={`${n}:${b.text}`} className={`${SUB} pl-4 -indent-4`}>
                      – {renderInlineMarkdown(b.text)}
                    </p>
                  ),
                )}
              </div>
            ))}
          </div>
          <div>
            <TextLink to={`${base}/station?q=${encodeURIComponent(s.title)}`}>{t('guide.ask')}</TextLink>
          </div>
        </section>
      ))}
    </div>
  );
}
