import { useState } from 'react';
import type { ApprovalCard as Card, Decision, EditableField } from '../../types';
import { SimBadge } from '../../ui/chips';
import { CitedText } from '../evidence/citations';
import { focusEvidence } from '../focus';
import { hhmm } from './Timeline';

export interface CardProps {
  card: Card; known: ReadonlySet<string>; pending: boolean; error?: string; canTakeOver: boolean;
  onDecide(d: Decision, body?: { values?: Record<string, string>; note?: string }): void; onTakeOver(): void;
}
const LABEL: Record<Decision, string> = { approve: 'Approve', modify: 'Send changes', reject: 'Reject' };
const btn = 'h-[30px] cursor-pointer rounded-lg border border-[var(--ark-divider-strong)] px-3 text-[13px] disabled:cursor-progress disabled:opacity-60';
const field = 'h-[30px] rounded-md border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-2 text-[13px] text-[var(--ark-text-default)]';

function Field({ f, value, onChange }: { f: EditableField; value: string; onChange(v: string): void }) {
  const common = { 'aria-label': f.label, value, onChange: (e: { target: { value: string } }) => onChange(e.target.value), className: field };
  return (
    <label className="flex flex-col gap-1 text-xs text-[var(--ark-text-subtle)]">
      {f.label}
      {f.kind === 'select' ? <select {...common}>{(f.options ?? []).map(o => <option key={o}>{o}</option>)}</select>
        : f.kind === 'datetime' ? <input type="datetime-local" {...common} value={toLocal(value)} />
        : f.kind === 'money' ? <input type="number" step="0.01" {...common} />
        : <input type="text" {...common} />}
    </label>
  );
}
// <input type=datetime-local> wants "YYYY-MM-DDTHH:mm"; fixtures carry an offset ISO string.
const toLocal = (v: string) => v.slice(0, 16);

export function ApprovalCard({ card, known, pending, error, canTakeOver, onDecide, onTakeOver }: CardProps) {
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(card.editableFields.map(f => [f.key, f.value])));
  const initial = () => Object.fromEntries(card.editableFields.map(f => [f.key, f.value]));
  const open = card.status === 'open';
  const can = (d: Decision) => card.allowedDecisions.includes(d) && (d !== 'modify' || card.editableFields.length > 0);
  const header = (
    <>
      <div className="flex-1">
        <h3 className="m-0 text-[15px] font-medium">{card.title}</h3>
        <div className="mt-[3px] text-xs text-[var(--ark-text-default)]">{card.policyReason}{open && card.expiresAt && ` · expires ${hhmm(card.expiresAt)}`}</div>
      </div>
      <SimBadge mode={card.runtimeMode} />
    </>
  );
  if (!open) {
    return (
      <details className="overflow-hidden rounded-[14px] border-[1.5px] border-[var(--ark-divider-strong)]">
        <summary className="flex cursor-pointer items-start gap-2.5 bg-[var(--ark-background-tint)] px-3.5 py-3">
          <span className="flex flex-1 flex-wrap items-baseline gap-2"><span className="text-[15px] font-medium">{card.title}</span>
            <span className="font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">{card.status}</span>
            {card.outcome && <span className="max-w-full truncate text-xs text-[var(--ark-text-subtle)]">{card.outcome}</span>}</span>
          <SimBadge mode={card.runtimeMode} />
        </summary>
        <div className="border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5 text-[13px] leading-[1.5]">
          {card.outcome && <p className="m-0 font-medium">{card.outcome}</p>}
          <p className="m-0 text-[var(--ark-text-subtle)]"><CitedText text={card.rationale} known={known} /></p>
        </div>
      </details>
    );
  }
  return (
    <article aria-label={card.title} className="overflow-hidden rounded-[14px] border-[1.5px] border-[var(--ark-text-default)]">
      <div className="flex items-start gap-2.5 bg-[color-mix(in_srgb,var(--ark-brand)_45%,transparent)] px-3.5 [html[data-theme=dark]_&]:bg-[color-mix(in_srgb,var(--ark-brand)_14%,transparent)] py-3">{header}</div>
      <dl className="m-0 grid grid-cols-2 border-t border-[var(--ark-divider-medium)] sm:grid-cols-4">
        {([['Impact', card.impact], ['Action state', card.lifecycle], ['Cost', card.cost], ['ETA', card.eta], ['Risk if skipped', card.riskIfSkipped]] as const).map(([k, v]) => (
          <div key={k} className="border-r border-[var(--ark-divider-medium)] px-3.5 py-2">
            <dt className="mb-[3px] font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">{k}</dt>
            <dd className={`m-0 ${k === 'Risk if skipped' ? 'text-[var(--ark-red)]' : ''}`}>{v ?? '—'}</dd>
          </div>
        ))}
        <div className="px-3.5 py-2">
          <dt className="mb-[3px] font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">Evidence</dt>
          <dd className="m-0 flex flex-wrap gap-1">
            {card.evidenceIds.map(id => known.has(id)
              ? <button key={id} type="button" onClick={() => focusEvidence(id)} aria-label={`Show evidence ${id}`} className="cursor-pointer rounded-[3px] border border-[var(--ark-divider-strong)] bg-[var(--ark-background-tint)] px-[3px] font-mono text-[10px] text-inherit hover:bg-[var(--ark-brand)] hover:text-[var(--ark-dark-100)]">{id}</button>
              : <span key={id} className="font-mono text-[10px]">{id}</span>)}
          </dd>
        </div>
      </dl>
      <div className="border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5 text-[13px] leading-[1.5]">
        {card.preview && <p>{card.preview}</p>}{card.requiredApprover && <p>Required approver: {card.requiredApprover}</p>}
        <CitedText text={card.rationale} known={known} />
        {card.alternatives.length > 0 && <div className="mt-1.5 text-xs text-[var(--ark-text-subtle)]">Alternatives: {card.alternatives.join(' · ')}</div>}
      </div>
      {(editing || rejecting) && <label className="block px-3.5 py-2">Reason / note (required)<textarea aria-label="Decision reason" required maxLength={2000} value={note} onChange={e => setNote(e.target.value)} /></label>}
      {editing && (
        <div className="grid grid-cols-1 gap-2 border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5 sm:grid-cols-2">
          {card.editableFields.map(f => <Field key={f.key} f={f} value={values[f.key] ?? ''} onChange={v => setValues(s => ({ ...s, [f.key]: v }))} />)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5">
        {can('approve') && <button type="button" disabled={pending} onClick={() => onDecide('approve')} className={`${btn} border-transparent bg-[var(--ark-text-default)] text-[var(--ark-background)]`}>Approve</button>}
        {can('modify') && (editing
          ? <><button type="button" disabled={pending || !note.trim()} onClick={() => onDecide('modify', { values, note: note.trim() })} className={btn}>{LABEL.modify}</button>
              <button type="button" disabled={pending} onClick={() => { setValues(initial()); setEditing(false); }} className={`${btn} border-transparent text-[var(--ark-text-subtle)]`}>Cancel</button></>
          : <button type="button" disabled={pending} onClick={() => setEditing(true)} className={btn}>Edit</button>)}
        {can('reject') && <button type="button" disabled={pending} onClick={() => { if (!rejecting) setRejecting(true); else if (note.trim()) onDecide('reject', { note: note.trim() }); }} className={btn}>{rejecting ? 'Confirm rejection' : 'Reject'}</button>}
        {canTakeOver && <button type="button" disabled={pending} onClick={onTakeOver} className={`${btn} ml-auto border-transparent text-[var(--ark-text-subtle)]`}>Take over</button>}
        {pending && (
          <span role="status" className="inline-flex items-center gap-1.5 text-xs text-[var(--ark-text-subtle)]">
            <i aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--ark-divider-strong)] border-t-[var(--ark-text-default)] motion-reduce:animate-none" />
            Sending… waiting for Station
          </span>
        )}
      </div>
      {error && <p role="alert" className="m-0 border-t border-[var(--ark-divider-medium)] px-3.5 py-2 text-[13px] text-[var(--ark-red)]">{error}</p>}
    </article>
  );
}
