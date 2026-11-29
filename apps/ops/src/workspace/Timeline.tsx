import { useState } from 'react';
import type { ActorRef, TimelineEntry } from '@arbio-station/api-client';
import { firstName, stamp } from '../i18n/format';
import { hasKey, useLocale, useT, type OpsLocale, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { StationMark } from '../agent/StationMark';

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

/** Actor as a name: "Station" for the agent, the guest's first name, a person's name. */
export function actorName(t: T, a: ActorRef): string {
  switch (a.type) {
    case 'bot':
      return t('who.station');
    case 'guest':
      return a.name ? firstName(a.name) : t('who.guest');
    case 'system':
      return t('who.system');
    default:
      return a.name || t('who.someone');
  }
}

function Item({ e }: { e: TimelineEntry }) {
  const t = useT();
  const loc = useLocale();
  const { main, original } = entryText(t, loc, e);
  return (
    <li className="grid grid-cols-[64px_1fr] gap-3 py-2 text-[14px] leading-[1.45]">
      <time dateTime={e.at} className="pt-px text-[12px] tabular-nums text-[var(--ark-text-subtle)]">{stamp(e.at, loc)}</time>
      <div className="min-w-0">
        <span className="inline-flex items-center gap-1.5 font-medium">
          {e.actor.type === 'bot' && <StationMark size={14} />}
          {actorName(t, e.actor)}
        </span>
        <span className="text-[var(--ark-text-subtle)]"> · </span>
        <span>{main}</span>
        {original && <div className="text-[12px] text-[var(--ark-text-subtle)]" lang="en">{original}</div>}
        {e.detail && <div className="mt-1 whitespace-pre-wrap rounded-[10px] bg-[var(--ark-background-tint)] px-3 py-2 text-[13px]">{e.detail}</div>}
      </div>
    </li>
  );
}

const SHOWN = 6;

/** "Who did what": newest first, the last six, then "Show all". */
export function Timeline({ entries }: { entries: readonly TimelineEntry[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const newest = entries.slice().reverse();
  const shown = all ? newest : newest.slice(0, SHOWN);
  if (newest.length === 0) return <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('timeline.empty')}</p>;
  return (
    <div>
      <ol className="m-0 list-none divide-y divide-[var(--ark-divider)] p-0">{shown.map((e) => <Item key={e.id} e={e} />)}</ol>
      {newest.length > SHOWN && (
        <button type="button" onClick={() => setAll((a) => !a)} className="ark-focusable mt-1 rounded-sm text-[13px] text-[var(--ark-text-subtle)] underline underline-offset-4 hover:text-[var(--ark-text-default)]">
          {all ? t('timeline.showLess') : t('timeline.showAll', { n: newest.length })}
        </button>
      )}
    </div>
  );
}
