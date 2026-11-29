import { ErrorState, Loading, StatusDot, TextLink } from '@arbio-station/ui';
import {
  BookOpen,
  ChevronRight,
  Clock,
  DoorOpen,
  Info,
  KeyRound,
  LifeBuoy,
  LogOut,
  type LucideIcon,
  MapPin,
  Search,
  Sofa,
  Sparkles,
  Wifi,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { guestApi } from '../api/guest';
import { useLoad } from '../api/load';
import { formatDay, getLocale, useT } from '../i18n/i18n';
import { stayDay } from '../domain/stay';
import { useStay } from '../StayContext';
import { CopyButton } from '../ui/CopyButton';
import { buildSections, type GuideSection, paragraphs, searchGuide } from './guide/sections';

const DOT = { ok: 'ink', out_of_order: 'amber', unknown: 'ring' } as const;
const SUB = 'text-[var(--ark-text-subtle)]';
const CARD = 'rounded-[20px] border border-[var(--ark-divider)] bg-[var(--ark-background)]';

const ICON: Record<string, LucideIcon> = {
  rules: BookOpen,
  amenities: Sofa,
  arrival: KeyRound,
  apartment: Sofa,
  house_rules: BookOpen,
  facilities: Sparkles,
  technical: Wrench,
  local: MapPin,
  departure: LogOut,
  other: Info,
};

/** A quick-info tile at the top of the guide. */
function Tile({ icon: Icon, label, value, sub, mono, to, action }: { icon: LucideIcon; label: string; value: string; sub?: string; mono?: boolean; to?: string; action?: React.ReactNode }) {
  const body = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-full bg-[var(--ark-background-tint)]">
          <Icon size={16} aria-hidden />
        </span>
        {to ? <ChevronRight size={16} aria-hidden className={SUB} /> : action}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className={`ark-t-display-14 ${SUB}`}>{label}</span>
        <span className="ark-t-display-18 break-words">{value}</span>
        {sub && <span className={`ark-t-display-14 break-all ${SUB} ${mono ? 'font-mono' : ''}`}>{sub}</span>}
      </span>
    </>
  );
  const cls = `${CARD} flex min-w-0 flex-col justify-between gap-4 p-4`;
  return to ? (
    <Link to={to} className={`${cls} ark-focusable transition-colors hover:bg-[var(--ark-background-tint)]`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** One guide item: a title row with its text below (or an amenity with its status). */
function Item({ i }: { i: GuideSection['items'][number] }) {
  if (i.status)
    return (
      <div className="flex items-center justify-between gap-4 py-3">
        <span className="ark-t-display-16">{i.title}</span>
        <span className={`ark-t-display-14 flex shrink-0 items-center gap-2 ${i.status === 'ok' ? SUB : ''}`}>
          <StatusDot tone={DOT[i.status]} />
          {i.body}
        </span>
      </div>
    );
  return (
    <div className="flex flex-col gap-1.5 py-3.5">
      {i.title && <p className="ark-t-display-16 font-medium">{i.title}</p>}
      {paragraphs(i.body).map((b, n) =>
        b.kind === 'p' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs have no other key.
          <p key={n} className={`ark-t-display-16 ${i.title ? SUB : ''}`}>
            {b.text}
          </p>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs have no other key.
          <p key={n} className={`ark-t-display-16 flex gap-2.5 ${SUB}`}>
            <span aria-hidden className="mt-[0.6em] h-1 w-1 shrink-0 rounded-full bg-current" />
            <span>{b.text}</span>
          </p>
        ),
      )}
    </div>
  );
}

/** The house guide: quick facts on top, then the guide in cards (GET /guest/guide + the stay's rules and amenities). */
export default function Guide() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const base = `/s/${reservationId}`;
  const { hash } = useLocation();
  const [q, setQ] = useState('');
  const guide = useLoad(useCallback(() => guestApi().guide(), []), `guide:${reservationId}`);
  const locale = getLocale();
  // biome-ignore lint/correctness/useExhaustiveDependencies: t is stable; the locale busts the memo
  const sections = useMemo(() => buildSections(stay, guide.data ?? { entries: [] }, t), [stay, guide.data, t, locale]);
  const shown = searchGuide(sections, q);
  const searching = q.trim().length > 0;
  const wifi = stay.unit.wifi;
  const departed = stay.stay.status === 'departed';

  useEffect(() => {
    if (hash && guide.data) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash, guide.data]);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="ark-t-display-40">{t('guide.title')}</h1>
        <p className={`ark-t-display-16 ${SUB}`}>{stay.unit.name}</p>
      </div>

      {!searching && !departed && (
        <div className="grid grid-cols-2 gap-3">
          <Tile
            icon={Wifi}
            label={t('guide.tile.wifi')}
            value={wifi?.ssid ?? t('guide.tile.none')}
            sub={wifi ? wifi.password : undefined}
            mono
            action={wifi ? <CopyButton value={wifi.password} label={t('guide.tile.wifi')} /> : undefined}
          />
          <Tile
            icon={Clock}
            label={t('guide.tile.checkout')}
            value={stay.stay.checkOutTime ?? '—'}
            sub={formatDay(stayDay(stay.stay.checkOut, stay.unit.timeZone))}
            to={`${base}/requests?kind=guest_requests_late_checkout`}
          />
          <Tile icon={DoorOpen} label={t('guide.tile.door')} value={t('guide.tile.doorValue')} to={`${base}/stay#getin`} />
          <Tile icon={LifeBuoy} label={t('guide.tile.help')} value={t('guide.tile.helpValue')} to={`${base}/emergency`} />
        </div>
      )}

      <div className="sticky top-0 z-[2] -mx-1 flex flex-col gap-3 bg-[var(--ark-background)] px-1 py-2">
        <label className={`${CARD} flex items-center gap-2.5 px-4 py-2.5 focus-within:border-[var(--ark-divider-strong)]`}>
          <Search size={16} aria-hidden className={SUB} />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label={t('guide.search.label')}
            placeholder={t('guide.search.placeholder')}
            className="ark-t-display-16 w-full border-0 bg-transparent outline-none placeholder:text-[var(--ark-text-subtle)]"
          />
        </label>
        {!searching && sections.length > 1 && (
          <nav aria-label={t('guide.jump')} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {sections.map((s) => {
              const Icon = ICON[s.id] ?? Info;
              return (
                <a
                  key={s.id}
                  href={`#${s.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  className="ark-focusable ark-t-display-14 flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--ark-divider)] px-3 py-1.5 hover:bg-[var(--ark-background-tint)]"
                >
                  <Icon size={14} aria-hidden />
                  {s.title}
                </a>
              );
            })}
          </nav>
        )}
      </div>

      {guide.loading && !guide.data && <Loading />}
      {guide.error != null && !guide.data && <ErrorState message={t('guide.error')} onRetry={guide.reload} />}
      {!guide.loading && shown.length === 0 && (
        <p className={SUB}>
          {t(searching ? 'guide.empty' : 'guide.nothing')} <TextLink to={`${base}/station`}>{t('guide.empty.link')}</TextLink>
        </p>
      )}

      <div className="flex flex-col gap-4">
        {shown.map((s) => {
          const Icon = ICON[s.id] ?? Info;
          return (
            <section key={s.id} id={s.id} className={`${CARD} flex scroll-mt-36 flex-col px-5 pb-2 pt-5`}>
              <div className="flex items-center gap-3 pb-1">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--ark-background-tint)]">
                  <Icon size={18} aria-hidden />
                </span>
                <h2 className="ark-t-display-20 flex-1">{s.title}</h2>
                <span className={`ark-t-display-14 tabular-nums ${SUB}`}>{s.items.length}</span>
              </div>
              <div className="flex flex-col divide-y divide-[var(--ark-divider)]">
                {s.items.map((i) => (
                  <Item key={i.id} i={i} />
                ))}
              </div>
              <div className="border-t border-[var(--ark-divider)] py-3">
                <TextLink to={`${base}/station?q=${encodeURIComponent(s.title)}`} muted>
                  {t('guide.ask')}
                </TextLink>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
