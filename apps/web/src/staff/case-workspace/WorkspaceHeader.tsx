import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { CaseCommand, CaseWorkspace } from '../types';
import { AiStateChip, PriorityChip, SimBadge, SlaCell } from '../ui/chips';

const CMD: Record<CaseCommand, string> = { claim: 'Claim', release: 'Release', escalate: 'Escalate', takeOver: 'Pause agent', handBack: 'Resume agent' };
const btn = 'h-[30px] cursor-pointer rounded-lg border border-[var(--ark-divider-strong)] px-3 text-[13px] disabled:cursor-progress disabled:opacity-60';

export function useBack(selected?: string) {
  const nav = useNavigate();
  const { state } = useLocation() as { state: { from?: string } | null };
  return () => nav('/staff' + (state?.from ?? ''), { state: { selected } });
}

export function BackButton({ selected }: { selected?: string }) {
  const back = useBack(selected);
  return <button type="button" onClick={back} className={btn}>← Back <kbd className="ml-1 rounded-[3px] border border-[var(--ark-divider-strong)] px-1 font-mono text-[10px] text-[var(--ark-text-subtle)]">esc</kbd></button>;
}

export function WorkspaceHeader({ ws, pending, actionError = {}, onCommand }: {
  ws: CaseWorkspace; pending: ReadonlySet<string>; actionError?: Record<string, string>; onCommand(c: CaseCommand, body?: { reason?: string; detail?: string; mode?: 'autonomous' | 'assist' }): void;
}) {
  const [form, setForm] = useState<CaseCommand | null>(null);
  const [reason, setReason] = useState('low_confidence');
  const [detail, setDetail] = useState('');
  const [mode, setMode] = useState<'autonomous' | 'assist'>('assist');
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const cmdErrors = Object.entries(actionError).filter(([k]) => k.startsWith('cmd:')).map(([, v]) => v);
  const { row, context } = ws;
  const back = useBack(row.caseId);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      const t = document.activeElement?.tagName;
      if (t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA') return;
      back();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });
  return (
    <header className="flex flex-wrap items-center gap-3 border-b border-[var(--ark-divider-medium)] px-4 py-2.5">
      <BackButton selected={row.caseId} />
      <PriorityChip p={row.priority} />
      <h1 className="m-0 text-lg font-medium tracking-[-0.01em]">{row.title}</h1>
      <span>{row.caseState.replaceAll('_', ' ')}</span>
      <AiStateChip state={row.aiState} reason={row.needsHumanReason} />
      <SimBadge mode={row.runtimeMode} />
      <div className="flex flex-wrap gap-3.5 text-xs text-[var(--ark-text-subtle)]">
        <span>{row.property} · {context.unit}</span><span>Guest {context.guestName} · {context.reservationRef}</span><span>{context.stay}</span>
        <span>SLA <SlaCell dueAt={row.dueAt} now={now} /></span>
      </div>
      <span className="flex-1" />
      {ws.allowedCommands.map(c => {
        const p = pending.has(`cmd:${c}`);
        return (
          <button key={c} type="button" disabled={pending.size > 0} aria-busy={p} onClick={() => c === 'escalate' || c === 'handBack' ? setForm(c) : onCommand(c)} className={`${btn} inline-flex items-center gap-1.5`}>
            {p && <i aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--ark-divider-strong)] border-t-[var(--ark-text-default)] motion-reduce:animate-none" />}
            {CMD[c]}
          </button>
        );
      })}
      {form && <form className="basis-full flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); onCommand(form, form === 'escalate' ? { reason, detail: detail.trim() } : { mode }); setForm(null); }}>
        {form === 'escalate' ? <><select aria-label="Escalation reason" value={reason} onChange={e => setReason(e.target.value)}>{['low_confidence', 'policy', 'security', 'safety', 'repeated_failure', 'conflicting_evidence', 'guest_request', 'provider_outage', 'budget_exhausted'].map(r => <option key={r}>{r}</option>)}</select><input aria-label="Escalation detail" required maxLength={2000} value={detail} onChange={e => setDetail(e.target.value)} /></> : <select aria-label="Resume mode" value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="assist">Assist: propose only</option><option value="autonomous">Autonomous</option></select>}
        <button type="submit" disabled={pending.size > 0 || (form === 'escalate' && !detail.trim())}>Confirm {CMD[form]}</button><button type="button" onClick={() => setForm(null)}>Cancel</button>
      </form>}
      {cmdErrors.map(m => <p key={m} role="alert" className="m-0 basis-full text-[13px] text-[var(--ark-red)]">{m}</p>)}
    </header>
  );
}
