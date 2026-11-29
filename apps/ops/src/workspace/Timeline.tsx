import { useState } from 'react';
import type { TimelineEntry, TimelineKind } from '@arbio-station/api-client';
import { stamp } from '../i18n/format';
import { hasKey, useLocale, useT, type OpsLocale, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { h2 } from '../ui/chips';

type Filter = 'all' | 'people' | 'work';
const FILTERS: [Filter, MessageKey][] = [
  ['all', 'timeline.all'],
  ['people', 'timeline.people'],
  ['work', 'timeline.work'],
];
const PEOPLE: ReadonlySet<TimelineKind> = new Set(['note', 'guest_message', 'guest_notified', 'conversation', 'handover', 'ownership']);
const WORK: ReadonlySet<TimelineKind> = new Set(['decision', 'action', 'subticket', 'status', 'priority', 'external', 'attachment']);
const keep = (f: Filter, e: TimelineEntry) => f === 'all' || (f === 'people' ? PEOPLE.has(e.kind) : WORK.has(e.kind));

const DOT: Partial<Record<TimelineKind, string>> = {
  created: 'bg-[var(--ark-text-default)]',
  status: 'bg-[#4a7fd6]',
  priority: 'bg-[var(--ark-red)]',
  note: 'bg-[var(--ark-amber)]',
  guest_message: 'bg-[var(--ark-text-default)]',
  guest_notified: 'bg-[#3fa66b]',
  decision: 'bg-[#3fa66b]',
  action: 'bg-[#4a7fd6]',
  handover: 'bg-[var(--ark-amber)]',
};

/**
 * The plain-language line. English uses the API's `label`; German translates known event
 * types and keeps the API line underneath, so nothing specific gets lost.
 */
export function entryText(t: T, loc: OpsLocale, e: TimelineEntry): { main: string; original: string | null } {
  if (loc === 'en') return { main: e.label, original: null };
  const key = `event.${e.eventType}`;
  if (hasKey(key)) return { main: t(key as MessageKey), original: e.label };
  return { main: e.label, original: null };
}

function Item({ e }: { e: TimelineEntry }) {
  const t = useT();
  const loc = useLocale();
  const { main, original } = entryText(t, loc, e);
  return (
    <li className="grid grid-cols-[76px_18px_1fr] gap-1.5 py-1.5 text-[13px]">
      <time dateTime={e.at} className="pt-0.5 font-mono text-[11px] text-[var(--ark-text-subtle)]">{stamp(e.at, loc)}</time>
      <i aria-hidden className={`mt-[5px] h-[9px] w-[9px] justify-self-center rounded-full ${DOT[e.kind] ?? 'bg-[var(--ark-divider-strong)]'}`} />
      <div className="min-w-0">
        <span>{main}</span>
        <span className="ml-1.5 text-[11px] text-[var(--ark-text-subtle)]">{e.actor.name}</span>
        {e.subticketId && <span className="ml-1.5 font-mono text-[10px] text-[var(--ark-text-subtle)]">{e.subticketId}</span>}
        {original && <div className="text-[11px] text-[var(--ark-text-subtle)]" lang="en">{original}</div>}
        {e.detail && <div className="mt-[3px] whitespace-pre-wrap rounded-[10px] bg-[var(--ark-background-tint)] px-2.5 py-1.5 leading-[1.45]">{e.detail}</div>}
      </div>
    </li>
  );
}

export function Timeline({ entries }: { entries: readonly TimelineEntry[] }) {
  const t = useT();
  const [f, setF] = useState<Filter>('all');
  // Newest first reads best in a working view; the API sends oldest first.
  const shown = entries.filter((e) => keep(f, e)).slice().reverse();
  return (
    <section className="px-[18px] py-3.5" aria-labelledby="timeline-title">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="timeline-title" className={`${h2} m-0`}>{t('timeline.title')}</h2>
        <div role="group" aria-label={t('timeline.filter')} className="inline-flex overflow-hidden rounded-[7px] border border-[var(--ark-divider-strong)]">
          {FILTERS.map(([id, key]) => (
            <button
              key={id}
              type="button"
              aria-pressed={f === id}
              onClick={() => setF(id)}
              className={`ark-focusable cursor-pointer px-2.5 py-1 text-xs ${f === id ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}
            >
              {t(key)}
            </button>
          ))}
        </div>
      </div>
      {shown.length ? <ol className="m-0 list-none p-0">{shown.map((e) => <Item key={e.id} e={e} />)}</ol> : <p className="text-[13px] text-[var(--ark-text-subtle)]">{t('timeline.empty')}</p>}
    </section>
  );
}
