import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { Button } from '../../ui/Button';
import { ErrorState } from '../../ui/ErrorState';
import { Loading } from '../../ui/Loading';
import { useOptionalSession } from '../StaffApp';
import type { CaseCommand, CaseCommandBody, CaseWorkspace as WS, CopilotCommand, CopilotMessage, Decision, HistoricalResolution } from '../types';
import { formatShortTimestamp } from '../ui/chips';
import { correctionTargets } from './copilot/correctionTargets';
import { CopilotPanel } from './copilot/CopilotPanel';
import { EvidencePanel } from './evidence/EvidencePanel';
import { SourceViewer } from './evidence/SourceViewer';
import { WorkspaceHeader, BackButton } from './WorkspaceHeader';
import { ApprovalCard } from './timeline/ApprovalCard';
import { CaseBrief } from './timeline/CaseBrief';
import { Plan } from './timeline/Plan';
import { Timeline } from './timeline/Timeline';
import { onFocusEvidence } from './focus';
import { useWorkspace } from './useWorkspace';

type Tab = 'evidence' | 'case' | 'copilot';
interface ViewProps {
  ws: WS; pending: ReadonlySet<string>; actionError: Record<string, string>;
  onDecide(cardId: string, d: Decision, body?: { values?: Record<string, string>; note?: string }): void;
  onTakeOverApproval?(id: string): void;
  onCommand(cmd: CaseCommand, body?: CaseCommandBody): void;
  onAddNote?(text: string): void;
  onSendDraft?(draft: string, message: CopilotMessage): void;
  streaming: CopilotMessage | null;
  onAsk(input: { text: string } | { command: CopilotCommand }): void; tab: Tab; onTab(t: Tab): void;
}
const sec = 'border-b border-[var(--ark-divider-medium)] px-[18px] py-3.5';
const h2 = 'mb-2 font-mono text-[11px] font-normal uppercase tracking-[0.02em] text-[var(--ark-text-subtle)]';

export function NotFoundCase() {
  return (
    <div className="p-6">
      <h1 className="mb-3 text-lg font-medium">Case not found</h1>
      <p className="mb-4 text-[var(--ark-text-subtle)]">It may have been removed, or the link is wrong.</p>
      <BackButton />
    </div>
  );
}

function HistoricalContextSection({ items }: { items: HistoricalResolution[] }) {
  const [sourceOpen, setSourceOpen] = useState<HistoricalResolution | null>(null);
  if (!items.length) return null;
  return (
    <section className={sec} aria-label="Historical context">
      <h2 className={h2}>Similar past resolutions · {items.length}</h2>
      <div className="flex flex-col gap-2.5">
        {items.map((h, i) => (
          <article key={h.resolutionId ?? `${h.sourceId}-${i}`} className="rounded-[10px] border border-[var(--ark-divider)] px-3 py-2.5 text-[13px]">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{h.objectLabel ? `${h.objectLabel} · ${h.symptom}` : h.symptom}</span>
              <span className="font-mono text-[11px] text-[var(--ark-text-subtle)]">
                {h.verified ? 'verified' : h.outcome.replaceAll('_', ' ')}
                {h.timeToResolveMinutes !== null ? ` · ${h.timeToResolveMinutes}m` : ''}
                {h.cost ? ` · ${h.cost}` : ''}
                {` · ${formatShortTimestamp(h.occurredAt)}`}
              </span>
            </div>
            <p className="m-0 text-[12px] leading-[1.45] text-[var(--ark-text-default)]">{h.summary}</p>
            {h.attemptedActions.length > 0 && (
              <div className="mt-1 text-[11px] text-[var(--ark-text-subtle)]">
                Actions: {h.attemptedActions.join(' → ')}
              </div>
            )}
            <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--ark-text-subtle)]">
              <span>Why: {h.relevanceReason}</span>
              <button type="button" onClick={() => setSourceOpen(h)} className="cursor-pointer underline">View source</button>
            </div>
          </article>
        ))}
      </div>
      {sourceOpen && (
        <SourceViewer
          sourceId={sourceOpen.sourceId}
          relevance={`${sourceOpen.score.toFixed(2)} · ${sourceOpen.relevanceReason}`}
          onClose={() => setSourceOpen(null)}
        />
      )}
    </section>
  );
}

function InternalNoteBox({
  pending, error, onAddNote,
}: {
  pending: boolean; error?: string; onAddNote(text: string): void;
}) {
  const [note, setNote] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = note.trim();
    if (!trimmed || pending) return;
    onAddNote(trimmed);
    setNote('');
  };
  return (
    <section className={sec} aria-label="Internal notes">
      <h2 className={h2}>Internal note</h2>
      <form onSubmit={submit} className="flex flex-col gap-2">
        <textarea
          aria-label="Internal note"
          placeholder="Add an internal note for staff (never shown to guests)…"
          rows={2}
          maxLength={4000}
          value={note}
          onChange={e => setNote(e.target.value)}
          className="ark-focusable w-full rounded-[10px] border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-3 py-2 text-[13px] text-[var(--ark-text-default)]"
        />
        {error && <p role="alert" className="m-0 text-[12px] text-[var(--ark-red)]">{error}</p>}
        <div className="flex justify-end">
          <Button type="submit" disabled={pending || !note.trim()} className="!min-h-8 !h-8 !px-3 !text-xs">
            {pending ? 'Saving…' : 'Add note'}
          </Button>
        </div>
      </form>
    </section>
  );
}

export function WorkspaceView({ ws, pending, actionError, onDecide, onCommand, onAddNote, onSendDraft, onTakeOverApproval, streaming, onAsk, tab, onTab }: ViewProps) {
  const session = useOptionalSession();
  const demo = session?.demoMode === true;
  const known = new Set(ws.evidence.map(e => e.id));
  const open = ws.approvals.filter(a => a.status === 'open');
  const decided = ws.approvals.filter(a => a.status !== 'open');
  const tabs: [Tab, string][] = [['evidence', `Evidence · ${ws.evidence.length}`], ['case', 'Case'], ['copilot', 'Copilot']];
  // Below 1100px only the active panel shows; at >= 1100px all three sit in the grid.
  const panel = (t: Tab, flex = false) => (tab === t ? (flex ? 'flex' : 'block') : 'hidden') + (flex ? ' min-[1100px]:flex' : ' min-[1100px]:block');
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--ark-background)] text-[var(--ark-text-default)]">
      <WorkspaceHeader ws={ws} pending={pending} actionError={actionError} onCommand={onCommand} />
      <div role="tablist" aria-label="Panels" className="flex border-b border-[var(--ark-divider-medium)] min-[1100px]:hidden">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => onTab(id)}
            className={`flex-1 cursor-pointer border-b-2 p-2.5 ${tab === id ? 'border-[var(--ark-text-default)] text-[var(--ark-text-default)]' : 'border-transparent text-[var(--ark-text-subtle)]'}`}>{label}</button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 min-[1100px]:grid-cols-[300px_minmax(0,1fr)_360px]">
        <div className={`${panel('evidence')} overflow-auto border-r border-[var(--ark-divider-medium)]`}><EvidencePanel evidence={ws.evidence} /></div>
        <section aria-label="Case" className={`${panel('case')} overflow-auto border-r border-[var(--ark-divider-medium)] pb-10`}>
          <CaseBrief brief={ws.brief} briefAt={ws.briefAt} confidence={ws.row.confidence} known={known} demo={demo} />
          <Plan steps={ws.plan} summary={ws.planSummary} known={known} />
          {ws.authoritative?.actions.map(a => <p key={a.action.id} className={sec}>{a.label}: {a.action.state.replaceAll('_', ' ')}</p>)}
          {ws.approvals.length > 0 && (
            <section className={sec} aria-label="Decisions">
              <h2 className={h2}>Needs your decision · {open.length}</h2>
              <div className="flex flex-col gap-3">
                {[...open, ...decided].map(c => (
                  <ApprovalCard key={c.id} card={c} known={known} pending={pending.size > 0} error={actionError[c.id]}
                    canTakeOver={!!onTakeOverApproval && (ws.authoritative ? c.canTakeOver === true : ws.allowedCommands.includes('takeOver'))}
                    onDecide={(d, body) => onDecide(c.id, d, body)} onTakeOver={() => onTakeOverApproval?.(c.id)} />
                ))}
              </div>
            </section>
          )}
          <HistoricalContextSection items={ws.historicalResolutions ?? []} />
          {onAddNote && <InternalNoteBox pending={pending.has('note')} error={actionError.note} onAddNote={onAddNote} />}
          <Timeline events={ws.timeline} known={known} />
        </section>
        <div className={`${panel('copilot', true)} min-h-0 flex-col overflow-hidden`}><CopilotPanel caseId={ws.row.caseId} messages={ws.copilot} streaming={streaming} paused={ws.row.aiState === 'paused' || ws.row.aiState === 'paused_by_human'}
          correctionTargets={correctionTargets(ws)} evidenceIds={known} error={actionError.copilot} sendingDraft={pending.has('draft')} draftError={actionError.draft}
          onAsk={onAsk} onSendDraft={onSendDraft} onHandBack={ws.allowedCommands.includes('handBack') || (ws.authoritative?.allowedCommands === undefined && (ws.row.aiState === 'paused' || ws.row.aiState === 'paused_by_human')) ? () => onCommand('handBack', { mode: 'assist' }) : undefined} />
        </div>
      </div>
    </div>
  );
}

export default function CaseWorkspace() {
  const { caseId = '' } = useParams();
  const w = useWorkspace(caseId);
  const [tab, setTab] = useState<Tab>('case');
  // Below 1100px the Evidence panel is display:none; a citation click must reveal it first.
  useEffect(() => onFocusEvidence(() => setTab('evidence')), []);
  if (w.error?.status === 404) return <NotFoundCase />;
  if (w.error) return <ErrorState message={w.error.title} />;
  if (!w.ws) return <Loading label="Loading case…" />;
  return (
    <><div role="status" className="px-4 text-xs">{w.actionError.live ?? w.live}</div><WorkspaceView ws={w.ws} pending={w.pending} actionError={w.actionError} onDecide={w.decide} onCommand={w.command} onAddNote={w.addNote} onSendDraft={w.sendDraft} onTakeOverApproval={w.takeOverApproval}
      streaming={w.streaming} onAsk={w.ask} tab={tab} onTab={setTab} /></>
  );
}
