import { useEffect, useRef, useState, type RefObject } from 'react';
import type { TicketView } from '@arbio-station/api-client';
import { Plus, Search } from 'lucide-react';
import { useBuildingList, useDirectory } from '../data/directory';
import { label, teamLabel } from '../i18n/format';
import { useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { btnPrimary } from '../ui/chips';
import { activeFilters, DEFAULT_QUERY, type ListQuery, PRIORITIES, STATUSES, TEAMS, VIEWS } from './query';

const VIEW_KEY: Record<TicketView, MessageKey> = {
  all: 'views.all',
  mine: 'views.mine',
  my_team: 'views.my_team',
  urgent: 'views.urgent',
  waiting_on_guest: 'views.waiting_on_guest',
  overdue: 'views.overdue',
};
const HOT: ReadonlySet<TicketView> = new Set(['urgent', 'overdue']);

export function ViewTabs({ view, counts, onChange }: { view: TicketView; counts: Readonly<Record<TicketView, number>> | null; onChange(v: TicketView): void }) {
  const t = useT();
  return (
    <div role="tablist" aria-label={t('views.label')} className="flex gap-0.5 overflow-x-auto border-b border-[var(--ark-divider)] px-4 pt-3">
      {VIEWS.map((id) => {
        const on = id === view;
        const n = counts?.[id];
        return (
          <button
            key={id}
            role="tab"
            aria-selected={on}
            type="button"
            onClick={() => onChange(id)}
            className={`ark-focusable flex shrink-0 items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-2 ${on ? 'border-[var(--ark-text-default)] text-[var(--ark-text-default)]' : 'border-transparent text-[var(--ark-text-subtle)]'}`}
          >
            <span>{t(VIEW_KEY[id])}</span>
            {n !== undefined && (
              <span className={`rounded px-[5px] py-px font-mono text-[11px] ${HOT.has(id) && n > 0 ? 'bg-[var(--ark-red)] text-white' : 'bg-[var(--ark-background-tint)]'}`}>{n}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function FilterMenu({ label: name, options, selected, onChange }: { label: string; options: { value: string; label: string }[]; selected: readonly string[]; onChange(next: string[]): void }) {
  const t = useT();
  const n = selected.length;
  return (
    <details
      className="relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.currentTarget.open) {
          e.stopPropagation();
          e.currentTarget.open = false;
          e.currentTarget.querySelector('summary')?.focus();
        }
      }}
    >
      <summary
        className={`ark-focusable inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-[var(--ark-divider-medium)] px-2.5 ${n ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}
      >
        {name}
        {n ? `: ${n}` : ''} ▾
      </summary>
      <div className="absolute left-0 top-9 z-20 flex max-h-[60vh] min-w-52 flex-col gap-1 overflow-auto rounded-lg border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] p-2 shadow-lg">
        {options.length === 0 && <span className="px-1 text-[var(--ark-text-subtle)]">{t('filters.none')}</span>}
        {options.map((o) => (
          <label key={o.value} className="flex cursor-pointer items-center gap-2 px-1 py-0.5">
            <input
              type="checkbox"
              className="ark-focusable"
              checked={selected.includes(o.value)}
              onChange={(e) => onChange(e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value))}
            />
            {o.label}
          </label>
        ))}
      </div>
    </details>
  );
}

export function SheetToolbar({ query, onChange, searchRef, onCreate }: { query: ListQuery; onChange(patch: Partial<ListQuery>): void; searchRef: RefObject<HTMLInputElement | null>; onCreate(): void }) {
  const t = useT();
  const dir = useDirectory();
  const buildings = useBuildingList();

  // Search is debounced and goes to the server (`q`).
  const [text, setText] = useState(query.q);
  const latest = useRef({ query, onChange });
  latest.current = { query, onChange };
  useEffect(() => setText(query.q), [query.q]);
  useEffect(() => {
    if (text === latest.current.query.q) return;
    const id = setTimeout(() => latest.current.onChange({ q: text }), 250);
    return () => clearTimeout(id);
  }, [text]);

  const people = [{ value: 'unassigned', label: t('filters.unassigned') }, ...(dir.data?.staff ?? []).map((s) => ({ value: s.staffId, label: s.name }))];
  for (const id of query.assignee) if (!people.some((p) => p.value === id)) people.push({ value: id, label: id });
  const n = activeFilters(query);

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ark-divider)] px-4 py-2.5">
      <label className="flex h-8 min-w-[200px] max-w-[340px] flex-[1_1_240px] items-center gap-2 rounded-lg border border-[var(--ark-divider-medium)] px-2.5">
        <Search size={14} aria-hidden className="text-[var(--ark-text-subtle)]" />
        <input
          ref={searchRef}
          type="search"
          aria-label={t('sheet.search')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
            if (e.key === 'Enter') onChange({ q: text });
          }}
          placeholder={t('sheet.searchPlaceholder')}
          className="ark-focusable min-w-0 flex-1 bg-transparent outline-none"
        />
        <kbd aria-hidden className="rounded-[3px] border border-[var(--ark-divider-medium)] px-1 font-mono text-[10px] text-[var(--ark-text-subtle)]">/</kbd>
      </label>
      <FilterMenu label={t('filters.status')} selected={query.status} onChange={(v) => onChange({ status: v as ListQuery['status'] })} options={STATUSES.map((s) => ({ value: s, label: label(t, 'status', s) }))} />
      <FilterMenu label={t('filters.priority')} selected={query.priority} onChange={(v) => onChange({ priority: v as ListQuery['priority'] })} options={PRIORITIES.map((p) => ({ value: p, label: label(t, 'priority', p) }))} />
      <FilterMenu label={t('filters.team')} selected={query.team} onChange={(v) => onChange({ team: v as ListQuery['team'] })} options={TEAMS.map((x) => ({ value: x, label: teamLabel(t, x) }))} />
      <FilterMenu label={t('filters.assignee')} selected={query.assignee} onChange={(v) => onChange({ assignee: v })} options={people} />
      <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--ark-divider-medium)] px-2">
        <span className="sr-only">{t('filters.building')}</span>
        <select
          className="ark-focusable max-w-[180px] bg-transparent text-[var(--ark-text-subtle)]"
          value={query.buildingId ?? ''}
          onChange={(e) => onChange({ buildingId: e.target.value || null })}
          aria-label={t('filters.building')}
        >
          <option value="">{t('filters.allBuildings')}</option>
          {(buildings.data ?? []).map((b) => (
            <option key={b.buildingId} value={b.buildingId}>{b.name}</option>
          ))}
          {query.buildingId && !buildings.data?.some((b) => b.buildingId === query.buildingId) && <option value={query.buildingId}>{query.buildingId}</option>}
        </select>
      </label>
      <label className="inline-flex items-center gap-1.5 text-[var(--ark-text-subtle)]">
        <input type="checkbox" className="ark-focusable" checked={query.includeClosed} onChange={(e) => onChange({ includeClosed: e.target.checked })} />
        {t('filters.includeClosed')}
      </label>
      {n > 0 && (
        <button type="button" className="ark-focusable text-[13px] text-[var(--ark-text-subtle)] underline underline-offset-4" onClick={() => onChange({ ...DEFAULT_QUERY, view: query.view, q: query.q, sort: query.sort, dir: query.dir })}>
          {t('filters.clear', { n })}
        </button>
      )}
      <span className="flex-1" />
      <button type="button" className={btnPrimary} onClick={onCreate}>
        <Plus size={14} aria-hidden /> {t('sheet.create')} <kbd aria-hidden className="ml-1 rounded-[3px] border border-current px-1 font-mono text-[10px] opacity-70">c</kbd>
      </button>
    </div>
  );
}
