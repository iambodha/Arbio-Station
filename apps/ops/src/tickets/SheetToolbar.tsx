import { useEffect, useRef, useState, type RefObject } from 'react';
import { Plus, Search, SlidersHorizontal, X, Download } from 'lucide-react';
import { useBuildingList, useDirectory } from '../data/directory';
import { label, teamLabel } from '../i18n/format';
import { useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { Menu } from '../ui/Menu';
import { activeFilters, DEFAULT_QUERY, type ListQuery, PRIORITIES, type Segment, SEGMENTS, STATUSES, TEAMS } from './query';

const SEG_KEY: Record<Segment, MessageKey> = {
  needs_you: 'seg.needs_you',
  on_it: 'seg.on_it',
  waiting: 'seg.waiting',
  sla_risk: 'seg.sla_risk',
  all: 'seg.all',
  done: 'seg.done',
};
const HOT: ReadonlySet<Segment> = new Set<Segment>(['needs_you', 'sla_risk']);

/** The list's segments as one quiet segmented control. */
export function Segments({ value, counts, onChange }: { value: Segment | null; counts: Partial<Record<Segment, number>>; onChange(v: Segment): void }) {
  const t = useT();
  return (
    <div role="tablist" aria-label={t('views.label')} className="flex gap-1 overflow-x-auto">
      {SEGMENTS.map((id) => {
        const on = id === value;
        const n = counts[id];
        return (
          <button
            key={id}
            role="tab"
            aria-selected={on}
            type="button"
            onClick={() => onChange(id)}
            className={`ark-focusable flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] transition-colors ${on ? 'bg-[var(--ark-text-default)] text-[var(--ark-background)]' : 'text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)] hover:text-[var(--ark-text-default)]'}`}
          >
            <span>{t(SEG_KEY[id])}</span>
            {n !== undefined && n > 0 && (
              <span className={`font-mono text-[11px] ${on ? 'opacity-70' : id === 'needs_you' ? 'rounded-full bg-[var(--ark-brand)] px-1.5 text-[var(--ark-dark-100)]' : ''}`}>{n}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function CheckGroup({ title, options, selected, onChange }: { title: string; options: { value: string; label: string }[]; selected: readonly string[]; onChange(next: string[]): void }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[12px] text-[var(--ark-text-subtle)]">{title}</legend>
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
        <span className="text-[12px] text-[var(--ark-text-subtle)]">{t('filters.assignee')}</span>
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
        <span className="text-[12px] text-[var(--ark-text-subtle)]">{t('filters.building')}</span>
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
        onClick={() => onChange({ status: DEFAULT_QUERY.status, priority: DEFAULT_QUERY.priority, team: DEFAULT_QUERY.team, assignee: DEFAULT_QUERY.assignee, buildingId: null, includeClosed: false })}
      >
        {t('filters.clearAll')}
      </button>
    </div>
  );
}

export function SheetToolbar({ query, onChange, searchRef, onCreate, onExport }: { query: ListQuery; onChange(patch: Partial<ListQuery>): void; searchRef: RefObject<HTMLInputElement | null>; onCreate(): void; onExport?(): void }) {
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
  const icon = 'ark-focusable relative grid h-8 w-8 shrink-0 place-items-center rounded-full text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)] hover:text-[var(--ark-text-default)]';

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full px-2.5 focus-within:bg-[var(--ark-background-tint)] hover:bg-[var(--ark-background-tint)]">
          <Search size={14} aria-hidden className="shrink-0 text-[var(--ark-text-subtle)]" />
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
            className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-[var(--ark-text-subtle)]"
          />
        </label>
        <Menu
          label={t('filters.title')}
          align="right"
          width="w-[440px]"
          triggerClass={`${icon} ${n ? 'text-[var(--ark-text-default)]' : ''}`}
          trigger={
            <>
              <SlidersHorizontal size={15} aria-hidden />
              {n > 0 && <span aria-hidden className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--ark-text-default)]" />}
            </>
          }
        >
          {() => <FilterPanel query={query} onChange={onChange} />}
        </Menu>
        {onExport && (
          <button type="button" onClick={onExport} aria-label={t('sheet.export')} title={t('sheet.exportTitle')} className={icon}>
            <Download size={15} aria-hidden />
          </button>
        )}
        <button type="button" onClick={onCreate} aria-label={t('sheet.create')} title={`${t('sheet.create')} (n)`} className={icon}>
          <Plus size={16} aria-hidden />
        </button>
      </div>
      <FilterChips query={query} onChange={onChange} />
    </div>
  );
}

/** The sheet's view tabs: underlined, with a count; red when a hot view has something in it. */
export function SheetTabs({ value, counts, onChange }: { value: Segment | null; counts: Partial<Record<Segment, number>>; onChange(v: Segment): void }) {
  const t = useT();
  return (
    <div role="tablist" aria-label={t('views.label')} className="flex gap-0.5 overflow-x-auto border-b border-[var(--ark-divider)] px-4 pt-3">
      {SEGMENTS.map((id) => {
        const on = id === value;
        const n = counts[id];
        return (
          <button
            key={id}
            role="tab"
            aria-selected={on}
            type="button"
            onClick={() => onChange(id)}
            className={`ark-focusable flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 pb-2.5 pt-2 text-[14px] ${on ? 'border-[var(--ark-text-default)] text-[var(--ark-text-default)]' : 'border-transparent text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]'}`}
          >
            <span>{t(SEG_KEY[id])}</span>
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
      <summary className={`ark-focusable inline-flex h-8 cursor-pointer list-none items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--ark-divider-medium)] px-2.5 text-[13px] ${n ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}>
        {name}
        {n ? `: ${n}` : ''} ▾
      </summary>
      <div className="absolute left-0 top-9 z-10 flex max-h-[60vh] min-w-48 flex-col gap-1 overflow-auto rounded-lg border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] p-2 text-[13px] shadow-lg">
        {options.length === 0 && <span className="px-1 text-[var(--ark-text-subtle)]">{t('common.loading')}</span>}
        {options.map((o) => (
          <label key={o.value} className="flex cursor-pointer items-center gap-2 px-1 py-0.5">
            <input
              type="checkbox"
              className="ark-focusable accent-[var(--ark-text-default)]"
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

const kbd = 'rounded-[3px] border border-[var(--ark-divider-medium)] px-1 font-mono text-[10px]';

/** Search, one dropdown per filter, export and new ticket, and the keyboard hint. */
export function SheetBar({ query, onChange, searchRef, onCreate, onExport }: { query: ListQuery; onChange(patch: Partial<ListQuery>): void; searchRef: RefObject<HTMLInputElement | null>; onCreate(): void; onExport?(): void }) {
  const t = useT();
  const dir = useDirectory();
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
  const btn = 'ark-focusable inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--ark-divider-medium)] px-2.5 text-[13px] hover:bg-[var(--ark-background-tint)]';
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ark-divider)] px-4 py-2.5">
      <label className="flex h-8 max-w-[340px] flex-[0_1_340px] items-center gap-2 rounded-lg border border-[var(--ark-divider-medium)] px-2.5">
        <Search size={14} aria-hidden className="shrink-0 text-[var(--ark-text-subtle)]" />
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
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--ark-text-subtle)]"
        />
        <kbd aria-hidden className={`${kbd} text-[var(--ark-text-subtle)]`}>/</kbd>
      </label>
      <FilterMenu label={t('filters.priority')} selected={query.priority} onChange={(v) => onChange({ priority: v as ListQuery['priority'] })} options={PRIORITIES.map((p) => ({ value: p, label: label(t, 'priority', p) }))} />
      <FilterMenu label={t('filters.status')} selected={query.status} onChange={(v) => onChange({ status: v as ListQuery['status'] })} options={STATUSES.map((s) => ({ value: s, label: label(t, 'status', s) }))} />
      <FilterMenu label={t('filters.team')} selected={query.team} onChange={(v) => onChange({ team: v as ListQuery['team'] })} options={TEAMS.map((x) => ({ value: x, label: teamLabel(t, x) }))} />
      <FilterMenu label={t('filters.assignee')} selected={query.assignee} onChange={(v) => onChange({ assignee: v })} options={people} />
      {activeFilters(query) > 0 && (
        <button type="button" className="ark-focusable rounded-sm text-[13px] text-[var(--ark-text-subtle)] underline underline-offset-4" onClick={() => onChange({ status: [], priority: [], team: [], assignee: [], buildingId: null, includeClosed: false })}>
          {t('filters.clearAll')}
        </button>
      )}
      <span className="flex-1" />
      <span className="hidden text-xs text-[var(--ark-text-subtle)] xl:inline">
        <kbd className={kbd}>j</kbd> <kbd className={kbd}>k</kbd> {t('sheet.keys.move')} · <kbd className={kbd}>↵</kbd> {t('sheet.keys.open')}
      </span>
      {onExport && (
        <button type="button" onClick={onExport} title={t('sheet.exportTitle')} className={btn}>
          <Download size={14} aria-hidden /> {t('sheet.export')}
        </button>
      )}
      <button type="button" onClick={onCreate} title={`${t('sheet.create')} (n)`} className={`${btn} border-[var(--ark-text-default)] bg-[var(--ark-text-default)] text-[var(--ark-background)] hover:bg-[var(--ark-text-default)]`}>
        <Plus size={14} aria-hidden /> {t('sheet.create')}
      </button>
    </div>
  );
}
