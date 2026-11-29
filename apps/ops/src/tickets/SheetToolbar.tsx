import { useEffect, useRef, useState, type RefObject } from 'react';
import { Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { useBuildingList, useDirectory } from '../data/directory';
import { label, teamLabel } from '../i18n/format';
import { useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { Menu } from '../ui/Menu';
import { activeFilters, DEFAULT_QUERY, type ListQuery, PRIORITIES, type SheetView, STATUSES, TEAMS, VIEWS } from './query';

const VIEW_KEY: Record<SheetView, MessageKey> = {
  all: 'views.all',
  needs_me: 'views.needs_me',
  mine: 'views.mine',
  my_team: 'views.my_team',
  urgent: 'views.urgent',
  waiting_on_guest: 'views.waiting_on_guest',
  overdue: 'views.overdue',
};
const HOT: ReadonlySet<SheetView> = new Set(['needs_me', 'urgent', 'overdue']);

/** Saved views as quiet tabs. */
export function ViewTabs({ view, counts, onChange }: { view: SheetView; counts: Partial<Record<SheetView, number>>; onChange(v: SheetView): void }) {
  const t = useT();
  return (
    <div role="tablist" aria-label={t('views.label')} className="flex gap-1 overflow-x-auto">
      {VIEWS.map((id) => {
        const on = id === view;
        const n = counts[id];
        return (
          <button
            key={id}
            role="tab"
            aria-selected={on}
            type="button"
            onClick={() => onChange(id)}
            className={`ark-focusable flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] transition-colors ${on ? 'bg-[var(--ark-text-default)] text-[var(--ark-background)]' : 'text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)] hover:text-[var(--ark-text-default)]'}`}
          >
            <span>{t(VIEW_KEY[id])}</span>
            {n !== undefined && n > 0 && <span className={`font-mono text-[11px] ${on ? 'opacity-70' : HOT.has(id) ? 'text-[var(--ark-text-default)]' : ''}`}>{n}</span>}
          </button>
        );
      })}
    </div>
  );
}

function CheckGroup({ title, options, selected, onChange }: { title: string; options: { value: string; label: string }[]; selected: readonly string[]; onChange(next: string[]): void }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
      <legend className="ark-t-mono-11uc mb-1.5 p-0 text-[var(--ark-text-subtle)]">{title}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex cursor-pointer items-center gap-2 py-0.5 text-[13px]">
          <input
            type="checkbox"
            className="ark-focusable accent-[var(--ark-text-default)]"
            checked={selected.includes(o.value)}
            onChange={(e) => onChange(e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value))}
          />
          <span className="truncate">{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** Every filter in one popover. */
function FilterPanel({ query, onChange }: { query: ListQuery; onChange(patch: Partial<ListQuery>): void }) {
  const t = useT();
  const dir = useDirectory();
  const buildings = useBuildingList();
  const people = [{ value: 'unassigned', label: t('filters.unassigned') }, ...(dir.data?.staff ?? []).map((s) => ({ value: s.staffId, label: s.name }))];
  for (const id of query.assignee) if (!people.some((p) => p.value === id)) people.push({ value: id, label: id });
  return (
    <div className="flex max-h-[70vh] flex-col gap-4 overflow-auto p-2.5">
      <div className="grid grid-cols-2 gap-4">
        <CheckGroup title={t('filters.status')} selected={query.status} onChange={(v) => onChange({ status: v as ListQuery['status'] })} options={STATUSES.map((s) => ({ value: s, label: label(t, 'status', s) }))} />
        <div className="flex flex-col gap-4">
          <CheckGroup title={t('filters.priority')} selected={query.priority} onChange={(v) => onChange({ priority: v as ListQuery['priority'] })} options={PRIORITIES.map((p) => ({ value: p, label: label(t, 'priority', p) }))} />
          <CheckGroup title={t('filters.team')} selected={query.team} onChange={(v) => onChange({ team: v as ListQuery['team'] })} options={TEAMS.map((x) => ({ value: x, label: teamLabel(t, x) }))} />
        </div>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('filters.assignee')}</span>
        <select
          className="ark-focusable h-9 rounded-[10px] border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] px-2 text-[13px]"
          value={query.assignee[0] ?? ''}
          onChange={(e) => onChange({ assignee: e.target.value ? [e.target.value] : [] })}
        >
          <option value="">{t('filters.anyone')}</option>
          {people.map((p) => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('filters.building')}</span>
        <select
          className="ark-focusable h-9 rounded-[10px] border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] px-2 text-[13px]"
          value={query.buildingId ?? ''}
          onChange={(e) => onChange({ buildingId: e.target.value || null })}
        >
          <option value="">{t('filters.allBuildings')}</option>
          {(buildings.data ?? []).map((b) => (
            <option key={b.buildingId} value={b.buildingId}>{b.name}</option>
          ))}
        </select>
      </label>
      <label className="flex cursor-pointer items-center gap-2 text-[13px]">
        <input type="checkbox" className="ark-focusable accent-[var(--ark-text-default)]" checked={query.includeClosed} onChange={(e) => onChange({ includeClosed: e.target.checked })} />
        {t('filters.includeClosed')}
      </label>
    </div>
  );
}

/** Active filters as removable chips. */
function FilterChips({ query, onChange }: { query: ListQuery; onChange(patch: Partial<ListQuery>): void }) {
  const t = useT();
  const dir = useDirectory();
  const buildings = useBuildingList();
  const chips: { key: string; text: string; remove: () => void }[] = [
    ...query.status.map((s) => ({ key: `s:${s}`, text: label(t, 'status', s), remove: () => onChange({ status: query.status.filter((x) => x !== s) }) })),
    ...query.priority.map((p) => ({ key: `p:${p}`, text: label(t, 'priority', p), remove: () => onChange({ priority: query.priority.filter((x) => x !== p) }) })),
    ...query.team.map((x) => ({ key: `t:${x}`, text: teamLabel(t, x), remove: () => onChange({ team: query.team.filter((y) => y !== x) }) })),
    ...query.assignee.map((a) => ({
      key: `a:${a}`,
      text: a === 'unassigned' ? t('filters.unassigned') : dir.names.get(a) ?? a,
      remove: () => onChange({ assignee: query.assignee.filter((x) => x !== a) }),
    })),
    ...(query.buildingId
      ? [{ key: 'b', text: buildings.data?.find((b) => b.buildingId === query.buildingId)?.name ?? t('filters.building'), remove: () => onChange({ buildingId: null }) }]
      : []),
    ...(query.includeClosed ? [{ key: 'c', text: t('filters.includeClosed'), remove: () => onChange({ includeClosed: false }) }] : []),
  ];
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.map((c) => (
        <button key={c.key} type="button" onClick={c.remove} aria-label={t('filters.remove', { name: c.text })} className="ark-focusable inline-flex items-center gap-1 rounded-full bg-[var(--ark-background-tint)] py-1 pl-2.5 pr-2 text-[12px] hover:bg-[var(--ark-background-soft)]">
          {c.text} <X size={12} aria-hidden />
        </button>
      ))}
      <button
        type="button"
        className="ark-focusable ml-1 rounded-sm text-[12px] text-[var(--ark-text-subtle)] underline underline-offset-4"
        onClick={() => onChange({ ...DEFAULT_QUERY, view: query.view, q: query.q, sort: query.sort, dir: query.dir })}
      >
        {t('filters.clearAll')}
      </button>
    </div>
  );
}

export function SheetToolbar({ query, onChange, searchRef, onCreate }: { query: ListQuery; onChange(patch: Partial<ListQuery>): void; searchRef: RefObject<HTMLInputElement | null>; onCreate(): void }) {
  const t = useT();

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

  const n = activeFilters(query);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-[200px] max-w-[360px] flex-[1_1_240px] items-center gap-2 rounded-full border border-[var(--ark-divider-medium)] px-3.5 focus-within:border-[var(--ark-text-default)]">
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
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
          />
          <kbd aria-hidden className="rounded-[3px] border border-[var(--ark-divider-medium)] px-1 font-mono text-[10px] text-[var(--ark-text-subtle)]">/</kbd>
        </label>
        <Menu
          label={t('filters.title')}
          align="left"
          width="w-[440px]"
          triggerClass={`ark-focusable inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13px] ${n ? 'border-[var(--ark-text-default)]' : 'border-[var(--ark-divider-medium)] text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]'}`}
          trigger={
            <>
              <SlidersHorizontal size={14} aria-hidden /> {t('filters.title')}
              {n > 0 && <span className="font-mono text-[11px]">{n}</span>}
            </>
          }
        >
          {() => <FilterPanel query={query} onChange={onChange} />}
        </Menu>
        <span className="flex-1" />
        <button type="button" onClick={onCreate} className="ark-focusable inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)] hover:text-[var(--ark-text-default)]">
          <Plus size={14} aria-hidden /> {t('sheet.create')}
        </button>
      </div>
      <FilterChips query={query} onChange={onChange} />
    </div>
  );
}
