import { useState } from 'react';
import type { ActorRef, TimelineEntry } from '@arbio-station/api-client';
import { firstName, stamp } from '../i18n/format';
import { hasKey, useLocale, useT, type OpsLocale, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { User } from 'lucide-react';
import { StationMark } from '../agent/StationMark';
import { initials } from '../session/session';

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

/** One icon per actor type: Station's sparkle, a person's initials, the guest. */
export function ActorIcon({ a }: { a: ActorRef }) {
  if (a.type === 'bot') return <StationMark size={20} />;
  const base = 'grid h-5 w-5 shrink-0 place-items-center rounded-full text-[9px] font-medium';
  if (a.type === 'guest')
    return (
      <span aria-hidden className={`${base} bg-[var(--ark-background-tint)] text-[var(--ark-text-subtle)]`}>
        <User size={11} />
      </span>
    );
  if (a.type === 'system')
    return (
      <span aria-hidden className={`${base} text-[var(--ark-text-subtle)]`}>
        <i className="h-1.5 w-1.5 rounded-full bg-[var(--ark-divider-strong)]" />
      </span>
    );
  return <span aria-hidden className={`${base} bg-[var(--ark-text-default)] text-[var(--ark-background)]`}>{initials(a.name || '?')}</span>;
}

function Item({ e }: { e: TimelineEntry }) {
  const t = useT();
  const loc = useLocale();
  const { main, original } = entryText(t, loc, e);
  return (
    <li className="flex gap-3 py-2 text-[14px] leading-[1.45]">
      <span className="pt-px">
        <ActorIcon a={e.actor} />
      </span>
      <div className="min-w-0 flex-1">
        <span className="font-medium">{actorName(t, e.actor)}</span>
        <span className="text-[var(--ark-text-subtle)]"> · </span>
        <span>{main}</span>
        {original && <div className="text-[12px] text-[var(--ark-text-subtle)]" lang="en">{original}</div>}
        {e.detail && <div className="mt-1 whitespace-pre-wrap rounded-[10px] bg-[var(--ark-background-tint)] px-3 py-2 text-[13px]">{e.detail}</div>}
      </div>
      <time dateTime={e.at} className="shrink-0 pt-px text-[12px] tabular-nums text-[var(--ark-text-subtle)]">{stamp(e.at, loc)}</time>
    </li>
  );
}

const SHOWN = 8;

/** "Who did what": newest first, the last eight, then "Show all". */
export function Timeline({ entries }: { entries: readonly TimelineEntry[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const newest = entries.slice().reverse();
  const shown = all ? newest : newest.slice(0, SHOWN);
  if (newest.length === 0) return <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('timeline.empty')}</p>;
  return (
    <div>
      <ol className="m-0 list-none p-0">{shown.map((e) => <Item key={e.id} e={e} />)}</ol>
      {newest.length > SHOWN && (
        <button type="button" onClick={() => setAll((a) => !a)} className="ark-focusable mt-1 rounded-sm text-[13px] text-[var(--ark-text-subtle)] underline underline-offset-4 hover:text-[var(--ark-text-default)]">
          {all ? t('timeline.showLess') : t('timeline.showAll', { n: newest.length })}
        </button>
      )}
    </div>
  );
}
