import { MOCK_MODE } from '../client';
import { useEffect, useRef, useState } from 'react';
import type { CaseQuery, OperationsRow, ViewId } from '../types';

export const VIEW_TABS: { id: ViewId; label: string; hot: boolean }[] = [
  { id: 'all', label: 'All open', hot: false },
  { id: 'needs_me', label: 'Needs me', hot: true },
  { id: 'ai_managing', label: 'AI managing', hot: false },
  { id: 'waiting', label: 'Waiting', hot: false },
  { id: 'sla_risk', label: 'SLA risk', hot: true },
  { id: 'resolved', label: 'Resolved', hot: false },
];

export function ViewTabs({ view, counts, onChange }: { view: ViewId; counts: Partial<Record<ViewId, number>> | undefined; onChange(v: ViewId): void }) {
  return (
    <div role="tablist" aria-label="Views" className="flex flex-wrap gap-0.5 border-b border-[var(--ark-divider)] px-4 pt-3">
      {VIEW_TABS.map(t => {
        const on = t.id === view;
        const n = counts?.[t.id];
        return (
          <button
            key={t.id} role="tab" aria-selected={on} aria-label={n === undefined ? t.label : `${t.label} ${n}`} type="button" onClick={() => onChange(t.id)}
            className={`ark-focusable flex items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-2 ${on ? 'border-[var(--ark-text-default)] text-[var(--ark-text-default)]' : 'border-transparent text-[var(--ark-text-subtle)]'}`}
          >
            <span>{t.label}</span>
            {n !== undefined && (
              <span className={`rounded px-[5px] py-px font-mono text-[11px] ${on && t.hot && n > 0 ? 'bg-[var(--ark-red)] text-white' : 'bg-[var(--ark-background-tint)]'}`}>{n}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function FilterMenu({
  label, options, selected, open, onOpenChange, onChange,
}: {
  label: string; options: { value: string; label: string }[]; selected: string[];
  open: boolean; onOpenChange(open: boolean): void; onChange(next: string[]): void;
}) {
  const n = selected.length;
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerOrClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOpenChange(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        const hadFocus = ref.current?.contains(document.activeElement);
        onOpenChange(false);
        if (hadFocus) ref.current?.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerOrClick, true);
    document.addEventListener('click', onPointerOrClick, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointerOrClick, true);
      document.removeEventListener('click', onPointerOrClick, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, onOpenChange]);

  return (
    <details ref={ref} open={open} className="relative">
      <summary
        onClick={e => { e.preventDefault(); onOpenChange(!open); }}
        className={`ark-focusable inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-[var(--ark-divider-medium)] px-2.5 ${n ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}
      >
        {label}{n ? `: ${n}` : ''} ▾
      </summary>
      {open && (
        <div className="absolute left-0 top-9 z-10 flex max-h-72 min-w-44 flex-col gap-1 overflow-auto rounded-lg border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] p-2 shadow-lg">
          {options.length === 0 && <span className="px-1 text-[var(--ark-text-subtle)]">No options</span>}
          {options.map(o => (
            <label key={o.value} className="flex cursor-pointer items-center gap-2 px-1 py-0.5">
              <input
                type="checkbox" className="ark-focusable" checked={selected.includes(o.value)}
                onChange={e => onChange(e.target.checked ? [...selected, o.value] : selected.filter(v => v !== o.value))}
              />
              {o.label}
            </label>
          ))}
        </div>
      )}
    </details>
  );
}

const distinct = (xs: string[], keep: string[]) => [...new Set([...xs, ...keep])].sort();

export function SheetToolbar({ query, rows, onChange, searchRef }: {
  query: CaseQuery; rows: OperationsRow[]; onChange(patch: Partial<CaseQuery>): void; searchRef: React.RefObject<HTMLInputElement | null>;
}) {
  const f = query.filters;
  const setF = (patch: Partial<CaseQuery['filters']>) => {
    const next = { ...f, ...patch };
    if (!next.state?.length) delete next.state;
    if (!next.category?.length) delete next.category;
    onChange({ filters: next });
  };
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const toggleMenu = (name: string) => (nextOpen: boolean) => setOpenMenu(prev => nextOpen ? name : prev === name ? null : prev);

  const [text, setText] = useState(query.search);
  const latest = useRef({ query, onChange });
  latest.current = { query, onChange };
  useEffect(() => { setText(query.search); }, [query.search]);
  useEffect(() => {
    if (text === latest.current.query.search) return;
    const id = setTimeout(() => latest.current.onChange({ search: text }), 200);
    return () => clearTimeout(id);
  }, [text]);

  const people = new Map<string, string>([['unassigned', 'Unassigned']]);
  for (const r of rows) if (r.assignee) people.set(r.assignee.id, r.assignee.name);
  for (const id of f.assignee) if (!people.has(id)) people.set(id, id);

  const categoryValues = distinct(rows.map(r => r.category).filter((v): v is string => !!v), f.category ?? []);
  const stateValues = distinct(rows.map(r => r.caseState), f.state ?? []);

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ark-divider)] px-4 py-2.5">
      <label className="flex h-8 max-w-[340px] flex-[0_1_340px] items-center gap-2 rounded-lg border border-[var(--ark-divider-medium)] px-2.5">
        <span aria-hidden className="text-[var(--ark-text-subtle)]">⌕</span>
        <input
          ref={searchRef} aria-label="Search" value={text} onChange={e => setText(e.target.value)}
          placeholder="Search cases, properties, guests…" className="ark-focusable flex-1 bg-transparent outline-none"
        />
        <kbd aria-hidden className="rounded-[3px] border border-[var(--ark-divider-medium)] px-1 font-mono text-[10px] text-[var(--ark-text-subtle)]">/</kbd>
      </label>
      <FilterMenu label="State" open={openMenu === 'State'} onOpenChange={toggleMenu('State')}
        selected={f.state ?? []} onChange={state => setF({ state: state as NonNullable<typeof f.state> })}
        options={stateValues.map(v => ({ value: v, label: v.replaceAll('_', ' ') }))} />
      <FilterMenu label="Priority" open={openMenu === 'Priority'} onOpenChange={toggleMenu('Priority')}
        selected={f.priority} onChange={priority => setF({ priority: priority as typeof f.priority })}
        options={(MOCK_MODE ? ['P1', 'P2', 'P3'] : ['urgent', 'high', 'medium', 'low']).map(v => ({ value: v, label: v }))} />
      <FilterMenu label="Category" open={openMenu === 'Category'} onOpenChange={toggleMenu('Category')}
        selected={f.category ?? []} onChange={category => setF({ category })}
        options={categoryValues.map(v => ({ value: v, label: v.replaceAll('_', ' ') }))} />
      <FilterMenu label="Property" open={openMenu === 'Property'} onOpenChange={toggleMenu('Property')}
        selected={f.property} onChange={property => setF({ property })}
        options={MOCK_MODE ? distinct(rows.map(r => r.property), f.property).map(v => ({ value: v, label: v })) : [...new Map(rows.filter(r => r.propertyId).map(r => [r.propertyId!, { value: r.propertyId!, label: r.property }])).values()]} />
      <FilterMenu label="AI state" open={openMenu === 'AI state'} onOpenChange={toggleMenu('AI state')}
        selected={f.aiState} onChange={aiState => setF({ aiState: aiState as typeof f.aiState })}
        options={distinct(rows.map(r => r.aiState), f.aiState).map(v => ({ value: v, label: v.replaceAll('_', ' ') }))} />
      <FilterMenu label="Assignee" open={openMenu === 'Assignee'} onOpenChange={toggleMenu('Assignee')}
        selected={f.assignee} onChange={assignee => setF({ assignee })}
        options={[...people].map(([value, label]) => ({ value, label }))} />
      <span className="flex-1" />
      <span className="text-xs text-[var(--ark-text-subtle)]">
        <kbd className="rounded-[3px] border border-[var(--ark-divider-medium)] px-1 font-mono text-[10px]">j</kbd>{' '}
        <kbd className="rounded-[3px] border border-[var(--ark-divider-medium)] px-1 font-mono text-[10px]">k</kbd> move ·{' '}
        <kbd className="rounded-[3px] border border-[var(--ark-divider-medium)] px-1 font-mono text-[10px]">↵</kbd> open
      </span>
    </div>
  );
}
