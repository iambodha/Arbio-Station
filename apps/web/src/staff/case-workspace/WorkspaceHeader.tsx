import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useOptionalSession } from '../StaffApp';
import { TERMINAL_STATES, type CaseCommand, type CaseCommandBody, type CaseWorkspace } from '../types';
import { AiStateChip, PriorityChip, SimBadge, SlaCell } from '../ui/chips';

const CMD: Record<CaseCommand, string> = {
  claim: 'Claim',
  release: 'Release',
  escalate: 'Escalate',
  takeOver: 'Pause agent',
  handBack: 'Resume agent',
  confirmFix: 'Confirm fix',
  cancel: 'Cancel case',
  reopen: 'Reopen case',
};
const btn = 'h-[30px] cursor-pointer rounded-lg border border-[var(--ark-divider-strong)] px-3 text-[13px] disabled:cursor-progress disabled:opacity-60';
const field = 'h-[30px] rounded-md border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-2 text-[13px] text-[var(--ark-text-default)]';

export function useBack(selected?: string) {
  const nav = useNavigate();
  const { state } = useLocation() as { state: { from?: string } | null };
  return () => nav('/staff' + (state?.from ?? ''), { state: { selected } });
}

export function BackButton({ selected }: { selected?: string }) {
  const back = useBack(selected);
  return <button type="button" onClick={back} className={btn}>← Back <kbd className="ml-1 rounded-[3px] border border-[var(--ark-divider-strong)] px-1 font-mono text-[10px] text-[var(--ark-text-subtle)]">esc</kbd></button>;
}

function commandsForWorkspace(ws: CaseWorkspace): CaseCommand[] {
  const { row } = ws;
  const terminal = TERMINAL_STATES.includes(row.caseState);
  const base: CaseCommand[] = [...ws.allowedCommands];
  if (base.length === 0 && ws.authoritative && ws.authoritative.allowedCommands === undefined && !terminal) {
    base.push(row.assignee ? 'release' : 'claim');
    const paused = row.aiState === 'paused' || row.aiState === 'paused_by_human' || ws.authoritative.agent.mode === 'paused';
    base.push(paused ? 'handBack' : 'takeOver');
    if (row.caseState !== 'needs_human') base.push('escalate');
  }
  if (!terminal) {
    if (!base.includes('confirmFix')) base.push('confirmFix');
    if (!base.includes('cancel')) base.push('cancel');
  } else if ((row.caseState === 'resolved' || row.caseState === 'failed') && !base.includes('reopen')) {
    base.push('reopen');
  }
  return base;
}

const NEEDS_FORM = new Set<CaseCommand>(['escalate', 'handBack', 'confirmFix', 'cancel', 'reopen']);

export function WorkspaceHeader({ ws, pending, actionError = {}, onCommand }: {
  ws: CaseWorkspace; pending: ReadonlySet<string>; actionError?: Record<string, string>;
  onCommand(c: CaseCommand, body?: CaseCommandBody): void;
}) {
  const session = useOptionalSession();
  const demo = session?.demoMode === true;
  const [form, setForm] = useState<CaseCommand | null>(null);
  const [reason, setReason] = useState('low_confidence');
  const [detail, setDetail] = useState('');
  const [mode, setMode] = useState<'autonomous' | 'assist'>('assist');
  const [verifyMethod, setVerifyMethod] = useState<NonNullable<CaseCommandBody['method']>>('human_override');
  const [verifySummary, setVerifySummary] = useState('');
  const [cancelReason, setCancelReason] = useState('not_a_problem');
  const [duplicateCaseId, setDuplicateCaseId] = useState('');
  const [cancelNote, setCancelNote] = useState('');
  const [reopenReason, setReopenReason] = useState('');

  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const cmdErrors = Object.entries(actionError).filter(([k]) => k.startsWith('cmd:')).map(([, v]) => v);
  const { row, context } = ws;
  const commands = commandsForWorkspace(ws);
  const back = useBack(row.caseId);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      const t = document.activeElement?.tagName;
      if (t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA') return;
      if (form) { setForm(null); return; }
      back();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const canSubmitForm = () => {
    if (pending.size > 0 || !form) return false;
    if (form === 'escalate') return !!detail.trim();
    if (form === 'confirmFix') return !!verifySummary.trim();
    if (form === 'cancel') return cancelReason !== 'duplicate' || !!duplicateCaseId.trim();
    if (form === 'reopen') return !!reopenReason.trim();
    return true;
  };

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
        <span>SLA <SlaCell dueAt={row.dueAt} now={now} demo={demo} slaRisk={row.slaRisk} /></span>
      </div>
      <span className="flex-1" />
      {commands.map(c => {
        const p = pending.has(`cmd:${c}`);
        return (
          <button
            key={c} type="button" disabled={pending.size > 0} aria-busy={p}
            onClick={() => NEEDS_FORM.has(c) ? setForm(prev => prev === c ? null : c) : onCommand(c)}
            className={`${btn} inline-flex items-center gap-1.5`}
          >
            {p && <i aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--ark-divider-strong)] border-t-[var(--ark-text-default)] motion-reduce:animate-none" />}
            {CMD[c]}
          </button>
        );
      })}
      {form && (
        <form
          className="flex basis-full flex-wrap items-center gap-2 pt-1"
          onSubmit={e => {
            e.preventDefault();
            if (!canSubmitForm()) return;
            if (form === 'escalate') onCommand('escalate', { reason, detail: detail.trim() });
            else if (form === 'handBack') onCommand('handBack', { mode });
            else if (form === 'confirmFix') onCommand('confirmFix', { method: verifyMethod, summary: verifySummary.trim() });
            else if (form === 'cancel') {
              onCommand('cancel', {
                reason: cancelReason,
                ...(cancelReason === 'duplicate' && duplicateCaseId.trim() ? { duplicateOfCaseId: duplicateCaseId.trim() } : {}),
                ...(cancelNote.trim() ? { note: cancelNote.trim() } : {}),
              });
            } else if (form === 'reopen') onCommand('reopen', { reason: reopenReason.trim() });
            setForm(null);
          }}
        >
          {form === 'escalate' && (
            <>
              <select aria-label="Escalation reason" className={field} value={reason} onChange={e => setReason(e.target.value)}>
                {['low_confidence', 'policy', 'security', 'safety', 'repeated_failure', 'conflicting_evidence', 'guest_request', 'provider_outage', 'budget_exhausted'].map(r => <option key={r} value={r}>{r}</option>)}
              </select>
              <input aria-label="Escalation detail" className={`${field} min-w-56 flex-1`} placeholder="Why does this need human attention?" required maxLength={2000} value={detail} onChange={e => setDetail(e.target.value)} />
            </>
          )}
          {form === 'handBack' && (
            <select aria-label="Resume mode" className={field} value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
              <option value="assist">Assist: propose only</option>
              <option value="autonomous">Autonomous</option>
            </select>
          )}
          {form === 'confirmFix' && (
            <>
              <select aria-label="Verification method" className={field} value={verifyMethod} onChange={e => setVerifyMethod(e.target.value as typeof verifyMethod)}>
                <option value="human_override">Staff verification (override)</option>
                <option value="staff_verification">Repair receipt verification</option>
                <option value="provider_confirmation">Provider confirmation</option>
                <option value="guest_confirmation">Guest confirmation</option>
              </select>
              <input aria-label="Verification summary" className={`${field} min-w-56 flex-1`} placeholder="How was the fix verified?" required maxLength={2000} value={verifySummary} onChange={e => setVerifySummary(e.target.value)} />
            </>
          )}
          {form === 'cancel' && (
            <>
              <select aria-label="Cancellation reason" className={field} value={cancelReason} onChange={e => setCancelReason(e.target.value)}>
                <option value="not_a_problem">Not a problem</option>
                <option value="guest_withdrew">Guest withdrew</option>
                <option value="reservation_cancelled">Reservation cancelled</option>
                <option value="duplicate">Duplicate case</option>
                <option value="other">Other</option>
              </select>
              {cancelReason === 'duplicate' && (
                <input aria-label="Duplicate case ID" className={field} placeholder="cas_…" required value={duplicateCaseId} onChange={e => setDuplicateCaseId(e.target.value)} />
              )}
              <input aria-label="Cancellation note" className={`${field} min-w-48 flex-1`} placeholder="Optional cancellation note…" maxLength={2000} value={cancelNote} onChange={e => setCancelNote(e.target.value)} />
            </>
          )}
          {form === 'reopen' && (
            <input aria-label="Reopen reason" className={`${field} min-w-56 flex-1`} placeholder="Why is this case being reopened?" required maxLength={1000} value={reopenReason} onChange={e => setReopenReason(e.target.value)} />
          )}
          <button type="submit" disabled={!canSubmitForm()} className={btn}>Confirm {CMD[form]}</button>
          <button type="button" onClick={() => setForm(null)} className={btn}>Dismiss</button>
        </form>
      )}
      {cmdErrors.map(m => <p key={m} role="alert" className="m-0 basis-full text-[13px] text-[var(--ark-red)]">{m}</p>)}
    </header>
  );
}
