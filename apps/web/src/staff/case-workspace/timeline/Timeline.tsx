import { useState } from 'react';
import { formatStaffName } from '../../api/map';
import type { TimelineEvent } from '../../types';
import { formatShortTimestamp } from '../../ui/chips';
import { CitedText } from '../evidence/citations';

export const hhmm = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Berlin' }).format(new Date(iso));

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' });
const stampFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Berlin' });
/** Time only for today (Berlin, real clock); "Thu 18:40" within a week; "12 Jun 10:30" beyond 6 days. */
export const stamp = (iso: string, now = new Date()) => {
  const d = new Date(iso);
  if (Math.abs(d.getTime() - now.getTime()) > 6 * 86_400_000) return formatShortTimestamp(iso);
  return dayFmt.format(d) === dayFmt.format(now) ? hhmm(iso) : stampFmt.format(d).replace(',', '');
};

type Filter = 'all' | 'conversation' | 'actions';
const FILTERS: [Filter, string][] = [['all', 'All'], ['conversation', 'Conversation'], ['actions', 'Actions']];
const keep = (f: Filter, e: TimelineEvent) =>
  f === 'all' || (f === 'conversation' ? e.turn !== null : e.kind === 'tool' || e.kind === 'receipt' || e.kind === 'approval');
const DOT: Record<TimelineEvent['tone'], string> = {
  neutral: 'bg-[var(--ark-divider-strong)]', ai: 'bg-[#4a7fd6]', guest: 'bg-[var(--ark-text-default)]',
  ok: 'bg-[#3fa66b]', warn: 'bg-[var(--ark-amber)]', danger: 'bg-[var(--ark-red)]',
};

function distinctDetail(e: TimelineEvent): string | null {
  if (!e.detail) return null;
  const trimmed = e.detail.trim();
  if (!trimmed) return null;
  if (!e.turn) return trimmed === e.label.trim() ? null : e.detail;
  const msgTexts = new Set([e.turn.text.trim(), e.turn.originalText?.trim()].filter((v): v is string => !!v));
  if (msgTexts.has(trimmed)) return null;
  const kept = e.detail.split('\n').filter(line => !msgTexts.has(line.trim()));
  return kept.length ? kept.join('\n') : null;
}

function Item({ e, known }: { e: TimelineEvent; known: ReadonlySet<string> }) {
  const [orig, setOrig] = useState(false);
  const t = e.turn;
  const detail = distinctDetail(e);
  const actor = e.actor ? formatStaffName(e.actor) : '';
  return (
    <li className="grid grid-cols-[64px_18px_1fr] gap-1.5 py-1.5 text-[13px]">
      <time dateTime={e.at} className="pt-0.5 font-mono text-[11px] text-[var(--ark-text-subtle)]">{stamp(e.at)}</time>
      <i aria-hidden className={`mt-[5px] h-[9px] w-[9px] justify-self-center rounded-full ${DOT[e.tone]}`} />
      <div>
        <span>{e.label}</span>{actor && <span className="text-[11px] text-[var(--ark-text-subtle)]">{` · ${actor}`}</span>}
        {t && (
          <div className="mt-[3px] rounded-[10px] bg-[var(--ark-background-tint)] px-2.5 py-1.5 leading-[1.45]">
            <span className="mr-1 font-mono text-[10px] uppercase text-[var(--ark-text-subtle)]">{t.channel} ·</span>
            {orig && t.originalText ? t.originalText : t.text}
            {t.originalText && (
              <button type="button" aria-pressed={orig} onClick={() => setOrig(o => !o)} className="ml-2 cursor-pointer text-xs text-[var(--ark-text-subtle)] underline">
                {orig ? 'Show translation' : `Show original (${t.language ?? 'orig'})`}
              </button>
            )}
          </div>
        )}
        {detail && <div className="mt-0.5 font-mono text-[11px] text-[var(--ark-text-subtle)]"><CitedText text={detail} known={known} /></div>}
      </div>
    </li>
  );
}

export function Timeline({ events, known }: { events: TimelineEvent[]; known: ReadonlySet<string> }) {
  const [f, setF] = useState<Filter>('all');
  const shown = events.filter(e => keep(f, e));
  return (
    <section className="px-[18px] py-3.5" aria-label="Activity">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="m-0 font-mono text-[11px] font-normal uppercase tracking-[0.02em] text-[var(--ark-text-subtle)]">Activity</h2>
        <div role="group" aria-label="Filter activity" className="inline-flex overflow-hidden rounded-[7px] border border-[var(--ark-divider-strong)]">
          {FILTERS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={f === id} onClick={() => setF(id)}
              className={`cursor-pointer px-2.5 py-1 text-xs ${f === id ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}>{label}</button>
          ))}
        </div>
      </div>
      {shown.length ? <ol className="m-0 list-none p-0">{shown.map(e => <Item key={e.id} e={e} known={known} />)}</ol>
        : <p className="text-[13px] text-[var(--ark-text-subtle)]">Nothing here yet.</p>}
    </section>
  );
}
