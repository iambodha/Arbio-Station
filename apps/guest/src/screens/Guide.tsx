import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { getLocale, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { StatusDot } from '@arbio-station/ui';
import { TextLink } from '@arbio-station/ui';
import { Divider } from '@arbio-station/ui';
import { searchGuide } from './guide/search';
import { amenityLabel, buildSections, parseTip, RULE_KEYS, TECH_KEYS } from './guide/sections';

const DOT = { operational: 'ink', out_of_order: 'amber', maintenance: 'amber', to_be_replaced: 'amber', not_available: 'ring' } as const;
const sub = 'text-[var(--ark-text-subtle)]';

export default function Guide() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const { hash } = useLocation();
  const [q, setQ] = useState('');
  const locale = getLocale();
  const sections = useMemo(() => buildSections(stay, t), [stay, t, locale]); // t is stable; locale busts the memo
  const shown = searchGuide(sections, q);

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);

  const render = (id: string): ReactNode => {
    const r = stay.houseRules;
    switch (id) {
      case 'rules':
        return RULE_KEYS.map((k) => r[k] && <p key={k}><span className={sub}>{t(`guide.rule.${k}`)}</span><br />{r[k]}</p>);
      case 'wifi':
        return stay.wifi && (
          <>
            <p><span className={sub}>{t('guide.wifi.network')}</span><br />{stay.wifi.ssid}</p>
            <p><span className={sub}>{t('guide.wifi.password')}</span><br /><span className="ark-t-mono-12uc normal-case">{stay.wifi.password}</span></p>
            {stay.wifi.routerLocation && <p><span className={sub}>{t('guide.wifi.router')}</span><br />{stay.wifi.routerLocation}</p>}
          </>
        );
      case 'technical':
        return TECH_KEYS.map((k) => stay.technical[k] && <p key={k}><span className={sub}>{t(`guide.tech.${k}`)}</span><br />{stay.technical[k]}</p>);
      case 'amenities':
        return stay.amenities.map((a) => (
          <p key={a.id} className="flex items-baseline gap-3">
            <StatusDot tone={DOT[a.status]} className="translate-y-[-1px]" />
            <span>
              {a.name}{a.location && <span className={sub}> · {a.location}</span>}
              <br /><span className={sub}>{amenityLabel(a, t)}</span>
            </span>
          </p>
        ));
      case 'checkout':
        return (
          <>
            <p className={sub}>{t('guide.checkoutBy', { time: stay.checkOutTime })}</p>
            {r.checkOutInstructions.map((c) => <p key={c.name}>{c.name}<br /><span className={sub}>{c.description}</span></p>)}
          </>
        );
      case 'tips':
        return stay.guideTips.map((g) => (
          <div key={g.id} className="flex flex-col gap-2">
            <p>{g.title}</p>
            {parseTip(g.bodyMarkdown).map((b, i) => b.kind === 'p'
              ? <p key={i} className={sub}>{b.text}</p>
              : <p key={i} className={`${sub} pl-4 -indent-4`}>– {b.text}</p>)}
          </div>
        ));
    }
  };

  return (
    <div className="flex flex-col gap-10">
      <h1 className="ark-t-display-40">{t('guide.title')}</h1>
      <input
        type="search" value={q} onChange={(e) => setQ(e.target.value)}
        aria-label={t('guide.search.label')} placeholder={t('guide.search.placeholder')}
        className="ark-focusable ark-t-display-18 w-full border-0 border-b border-[var(--ark-divider-strong)] bg-transparent py-2 placeholder:text-[var(--ark-text-subtle)]"
      />
      {shown.length === 0 && (
        <p className={sub}>
          {t('guide.empty')} <TextLink to={`/s/${reservationId}/station`}>{t('guide.empty.link')}</TextLink>
        </p>
      )}
      {shown.map((s) => (
        <section key={s.id} id={s.id} className="flex scroll-mt-20 flex-col gap-4">
          <Divider />
          <h2 className="ark-t-display-24">{s.title}</h2>
          <div className="flex flex-col gap-4 ark-t-display-16">{render(s.id)}</div>
          <div><TextLink to={`/s/${reservationId}/station?q=${encodeURIComponent(s.title)}`}>{t('guide.ask')}</TextLink></div>
        </section>
      ))}
    </div>
  );
}
