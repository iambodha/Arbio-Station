import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../ui/Button';
import type { CopilotCommand, CopilotMessage, CorrectionTarget } from '../../types';
import { focusEvidence } from '../focus';
import { CitedText } from '../evidence/citations';
import { CorrectStation } from './CorrectStation';

export const COMMAND_LABELS: Record<CopilotCommand, string> = {
  investigate: 'Investigate', compare_options: 'Compare options', draft_guest_reply: 'Draft guest reply',
  retry_vendor: 'Retry vendor', schedule_followup: 'Schedule follow-up', escalate: 'Escalate',
};

type Props = {
  correctionTargets?: CorrectionTarget[]; caseId: string; messages: CopilotMessage[]; streaming: CopilotMessage | null; paused: boolean; evidenceIds: ReadonlySet<string>; error?: string;
  sendingDraft?: boolean; draftError?: string;
  onAsk(input: { text: string } | { command: CopilotCommand }): void; onHandBack?(): void;
  onSendDraft?(draft: string, message: CopilotMessage): void;
};

const CHIP = 'ark-focusable ark-t-display-12 cursor-pointer rounded-full border border-[var(--ark-divider-strong)] bg-transparent px-2.5 py-1 text-xs hover:bg-[var(--ark-background-tint)] disabled:cursor-not-allowed disabled:opacity-50';

const SM = '!min-h-8 !h-8 !px-3 !text-xs';

function Steps({ steps }: { steps: CopilotMessage['steps'] }) {
  if (!steps.length) return null;
  return (
    <ul className="m-0 mb-1.5 list-none p-0 ark-t-display-12 text-[var(--ark-text-subtle)]">
      {steps.map(s => (
        <li key={s.id ?? s.label} className="flex items-center gap-1.5 py-px">
          {s.status === 'running'
            ? <span aria-hidden className="inline-block size-2.5 animate-spin rounded-full border-[1.5px] border-[var(--ark-divider-strong)] border-t-[var(--ark-text-default)] motion-reduce:animate-none" />
            : <span aria-hidden className="w-3 text-[10px]">{s.status === 'done' ? '✓' : '✕'}</span>}
          <span>{s.label}{s.status === 'running' && <span className="sr-only"> (running)</span>}{s.status === 'failed' && <span className="sr-only"> (failed)</span>}</span>
        </li>
      ))}
    </ul>
  );
}

function Message({
  m, known, onSendDraft, sendingDraft = false,
}: {
  m: CopilotMessage; known: ReadonlySet<string>;
  onSendDraft?(draft: string, message: CopilotMessage): void; sendingDraft?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draftValue, setDraftValue] = useState(m.draft ?? '');
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!editing && m.draft !== null) setDraftValue(m.draft);
  }, [m.draft, editing]);

  if (m.role === 'system') return <div className="self-center text-center font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">{m.text}</div>;
  if (m.role === 'staff') return <div className="ark-t-display-14 max-w-[85%] self-end rounded-[12px_12px_2px_12px] bg-[var(--ark-background-inverse)] px-[11px] py-[7px] text-[var(--ark-text-inverse)]">{m.text}</div>;
  return (
    <div className="ark-t-display-14 leading-normal">
      <Steps steps={m.steps} />
      {m.text && <CitedText text={m.text} known={known} />}
      {m.unsupportedClaims?.map((claim, i) => <p role="alert" key={i}>Unsupported claim: {claim}</p>)}
      {m.citations?.map(c => <button key={c.evidenceId} type="button" onClick={() => focusEvidence(c.evidenceId)}>{c.title}</button>)}
      {!!m.proposedActionIds?.length && <p>Proposed actions: {m.proposedActionIds.join(', ')}</p>}
      {m.draft && (
        <div className="mt-1.5">
          <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{sent ? 'Queued for guest delivery' : 'Draft, not sent'}</span>
          {editing ? (
            <textarea
              aria-label="Edit guest reply draft"
              rows={3}
              maxLength={4000}
              value={draftValue}
              onChange={e => setDraftValue(e.target.value)}
              className="mt-1 w-full rounded-[10px] border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-2.5 py-1.5 text-[13px] text-[var(--ark-text-default)]"
            />
          ) : (
            <div className="mt-0.5 rounded-[10px] bg-[var(--ark-background-tint)] px-2.5 py-1.5">{draftValue}</div>
          )}
          <div className="mt-1.5 flex gap-1.5">
            <Button
              disabled={!onSendDraft || sendingDraft || !draftValue.trim()}
              aria-busy={sendingDraft}
              onClick={() => {
                if (!onSendDraft || !draftValue.trim()) return;
                setEditing(false);
                setSent(true);
                onSendDraft(draftValue.trim(), m);
              }}
              className={SM}
            >
              Send to guest
            </Button>
            <Button
              variant="outline"
              disabled={!onSendDraft || sendingDraft}
              onClick={() => setEditing(v => !v)}
              className={SM}
            >
              {editing ? 'Done' : 'Edit'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CopilotPanel({ correctionTargets, caseId, messages, streaming, paused, evidenceIds, error, sendingDraft, draftError, onAsk, onHandBack, onSendDraft }: Props) {
  const [text, setText] = useState('');
  const [correcting, setCorrecting] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [messages, streaming]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || streaming) return;
    onAsk({ text: t }); setText('');
  };

  return (
    <aside aria-label="Copilot" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-[var(--ark-divider)] px-3.5 py-2.5">
        <span className="ark-t-mono-11uc">Copilot · this case</span>
        <span className="ark-t-display-12 rounded-full border border-[var(--ark-divider-medium)] px-2 text-[var(--ark-text-subtle)]">same agent as voice</span>
      </div>
      <div aria-live="polite" className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-3.5 py-3">
        {messages.map(m => <Message key={m.id} m={m} known={evidenceIds} onSendDraft={onSendDraft} sendingDraft={sendingDraft} />)}
        {streaming && <Message m={streaming} known={evidenceIds} onSendDraft={onSendDraft} sendingDraft={sendingDraft} />}
        <div ref={end} />
      </div>
      <div className="flex flex-wrap gap-1.5 border-t border-[var(--ark-divider)] px-3.5 py-2">
        {paused && onHandBack && <button type="button" onClick={onHandBack} className={`${CHIP} !border-transparent !bg-[var(--ark-brand)] !text-[var(--ark-dark-100)]`}>Resume in assist mode</button>}
        {(Object.keys(COMMAND_LABELS) as CopilotCommand[]).map(c => (
          <button key={c} type="button" disabled={!!streaming} onClick={() => onAsk({ command: c })} className={CHIP}>{COMMAND_LABELS[c]}</button>
        ))}
      </div>
      {(error || draftError) && <p role="alert" className="m-0 px-3.5 pt-2 ark-t-display-12 text-[var(--ark-red)]">{error ?? draftError}</p>}
      <form onSubmit={submit} className="flex gap-2 px-3.5 pb-3.5 pt-2.5">
        <input
          aria-label="Ask Station about this case" placeholder="Ask Station about this case…" value={text} onChange={e => setText(e.target.value)}
          className="ark-focusable ark-t-display-14 h-9 flex-1 rounded-[10px] border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-3 text-[var(--ark-text-default)]"
        />
        <Button type="submit" className={SM} disabled={!!streaming || !text.trim()}>Send</Button>
      </form>
      <button type="button" onClick={() => setCorrecting(true)} className="ark-focusable ark-t-display-12 text-xs cursor-pointer self-start border-0 bg-transparent px-3.5 pb-2.5 text-[var(--ark-text-subtle)] underline">Something wrong? Correct Station</button>
      <CorrectStation targets={correctionTargets} caseId={caseId} open={correcting} onClose={() => setCorrecting(false)} />
    </aside>
  );
}
