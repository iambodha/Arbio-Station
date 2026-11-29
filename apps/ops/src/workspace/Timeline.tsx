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

/** Internal references ("(HOW_WE_WORK §1)", "units.json …") are for the agent, not for people. */
const clean = (text: string): string =>
  text.replace(/\s*\((?:[A-Z_]+(?:\.md)?|[a-z_]+\.json)[^)]*\)/g, '').replace(/\s{2,}/g, ' ').trim();

/** "Test Lead moved the ticket…" under "Test Lead" → "moved the ticket…". */
const withoutActor = (main: string, name: string): string =>
  name && main.startsWith(`${name} `) ? main.slice(name.length + 1) : main;

/** One line per event; a detail (reason, note) opens on click so the list stays short. */
function Item({ e }: { e: TimelineEntry }) {
  const t = useT();
  const loc = useLocale();
  const [open, setOpen] = useState(false);
  const { main, original } = entryText(t, loc, e);
  const name = actorName(t, e.actor);
  const text = clean(withoutActor(main, name));
  const detail = e.detail ? clean(e.detail) : '';
  const more = !!detail || !!original;
  const row = (
    <>
      <span className="pt-px">
        <ActorIcon a={e.actor} />
      </span>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{name}</span>
        <span className="text-[var(--ark-text-subtle)]"> · </span>
        <span>{text}</span>
        {more && !open && <span className="text-[var(--ark-text-subtle)]"> · …</span>}
      </span>
      <time dateTime={e.at} className="shrink-0 pt-px text-[12px] tabular-nums text-[var(--ark-text-subtle)]">{stamp(e.at, loc)}</time>
    </>
  );
  return (
    <li className="text-[13px] leading-[1.45]">
      {more ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="ark-focusable -mx-2 flex w-[calc(100%+16px)] gap-2.5 rounded-[8px] px-2 py-1.5 text-left hover:bg-[var(--ark-background-tint)]">
          {row}
        </button>
      ) : (
        <div className="flex gap-2.5 py-1.5">{row}</div>
      )}
      {open && (
        <div className="mb-1.5 ml-[30px] flex flex-col gap-1">
          {detail && <div className="whitespace-pre-wrap rounded-[10px] bg-[var(--ark-background-tint)] px-3 py-2 text-[13px]">{detail}</div>}
          {original && <div className="text-[12px] text-[var(--ark-text-subtle)]" lang="en">{original}</div>}
        </div>
      )}
    </li>
  );
}

const SHOWN = 5;

/**
 * "Who did what", short: newest first, the last five things people, the guest or Station did.
 * System updates and older entries are one click away ("Show all"), so nothing is lost.
 */
export function Timeline({ entries }: { entries: readonly TimelineEntry[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const newest = entries.slice().reverse();
  const important = newest.filter((e) => e.actor.type !== 'system');
  const shown = all ? newest : (important.length ? important : newest).slice(0, SHOWN);
  const hidden = newest.length - shown.length;
  if (newest.length === 0) return <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('timeline.empty')}</p>;
  return (
    <div>
      <ol className="m-0 list-none p-0">{shown.map((e) => <Item key={e.id} e={e} />)}</ol>
      {(hidden > 0 || all) && (
        <button type="button" onClick={() => setAll((a) => !a)} className="ark-focusable mt-1 rounded-sm text-[13px] text-[var(--ark-text-subtle)] underline underline-offset-4 hover:text-[var(--ark-text-default)]">
          {all ? t('timeline.showLess') : t('timeline.showAll', { n: newest.length })}
        </button>
      )}
    </div>
  );
}
