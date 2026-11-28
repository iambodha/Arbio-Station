import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { ErrorState } from '../../ui/ErrorState';
import { Loading } from '../../ui/Loading';
import type { CaseCommand, CaseWorkspace as WS, CopilotCommand, CopilotMessage, Decision } from '../types';
import { CopilotPanel } from './copilot/CopilotPanel';
import { EvidencePanel } from './evidence/EvidencePanel';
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
  onCommand(cmd: CaseCommand): void; streaming: CopilotMessage | null;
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

export function WorkspaceView({ ws, pending, actionError, onDecide, onCommand, streaming, onAsk, tab, onTab }: ViewProps) {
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
        <main aria-label="Case" className={`${panel('case')} overflow-auto border-r border-[var(--ark-divider-medium)] pb-10`}>
          <CaseBrief brief={ws.brief} briefAt={ws.briefAt} confidence={ws.row.confidence} known={known} />
          <Plan steps={ws.plan} />
          {ws.approvals.length > 0 && (
            <section className={sec} aria-label="Decisions">
              <h2 className={h2}>Needs your decision · {open.length}</h2>
              <div className="flex flex-col gap-3">
                {[...open, ...decided].map(c => (
                  <ApprovalCard key={c.id} card={c} known={known} pending={pending.has(c.id)} error={actionError[c.id]}
                    canTakeOver={ws.allowedCommands.includes('takeOver')}
                    onDecide={(d, body) => onDecide(c.id, d, body)} onTakeOver={() => onCommand('takeOver')} />
                ))}
              </div>
            </section>
          )}
          <Timeline events={ws.timeline} known={known} />
        </main>
        <div className={`${panel('copilot', true)} min-h-0 flex-col overflow-hidden`}><CopilotPanel caseId={ws.row.caseId} messages={ws.copilot} streaming={streaming} paused={ws.row.aiState === 'paused'}
          evidenceIds={known} error={actionError.copilot} onAsk={onAsk} onHandBack={() => onCommand('handBack')} />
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
    <WorkspaceView ws={w.ws} pending={w.pending} actionError={w.actionError} onDecide={w.decide} onCommand={w.command}
      streaming={w.streaming} onAsk={w.ask} tab={tab} onTab={setTab} />
  );
}
