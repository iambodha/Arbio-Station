import { Divider, ErrorState, Loading, StatusDot, TextLink } from '@arbio-station/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { guestApi } from '../api/guest';
import { useLoad } from '../api/load';
import { getLocale, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { buildSections, paragraphs, searchGuide } from './guide/sections';

const DOT = { ok: 'ink', out_of_order: 'amber', unknown: 'ring' } as const;
const SUB = 'text-[var(--ark-text-subtle)]';

/** The house guide: GET /guest/guide plus the stay's house rules and amenities. */
export default function Guide() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const { hash } = useLocation();
  const [q, setQ] = useState('');
  const guide = useLoad(useCallback(() => guestApi().guide(), []), `guide:${reservationId}`);
  const locale = getLocale();
  // biome-ignore lint/correctness/useExhaustiveDependencies: t is stable; the locale busts the memo
  const sections = useMemo(() => buildSections(stay, guide.data ?? { entries: [] }, t), [stay, guide.data, t, locale]);
  const shown = searchGuide(sections, q);

  useEffect(() => {
    if (hash && guide.data) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash, guide.data]);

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
      {guide.loading && !guide.data && <Loading />}
      {guide.error != null && !guide.data && <ErrorState message={t('guide.error')} onRetry={guide.reload} />}
      {!guide.loading && shown.length === 0 && (
        <p className={SUB}>
          {t(q.trim() ? 'guide.empty' : 'guide.nothing')} <TextLink to={`/s/${reservationId}/station`}>{t('guide.empty.link')}</TextLink>
        </p>
      )}
      {shown.map((s) => (
        <section key={s.id} id={s.id} className="flex scroll-mt-20 flex-col gap-4">
          <Divider />
          <h2 className="ark-t-display-24">{s.title}</h2>
          <div className="ark-t-display-16 flex flex-col gap-4">
            {s.items.map((i) =>
              i.status ? (
                <p key={i.id} className="flex items-baseline gap-3">
                  <StatusDot tone={DOT[i.status]} className="translate-y-[-1px]" />
                  <span>
                    {i.title}
                    <br />
                    <span className={SUB}>{i.body}</span>
                  </span>
                </p>
              ) : (
                <div key={i.id} className="flex flex-col gap-1">
                  {i.title && <p>{i.title}</p>}
                  {paragraphs(i.body).map((b, n) =>
                    b.kind === 'p' ? (
                      <p key={n} className={i.title ? SUB : ''}>
                        {b.text}
                      </p>
                    ) : (
                      <p key={n} className={`${SUB} pl-4 -indent-4`}>
                        – {b.text}
                      </p>
                    ),
                  )}
                </div>
              ),
            )}
          </div>
          <div>
            <TextLink to={`/s/${reservationId}/station?q=${encodeURIComponent(s.title)}`}>{t('guide.ask')}</TextLink>
          </div>
        </section>
      ))}
    </div>
  );
}
