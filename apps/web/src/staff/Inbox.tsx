import { useMemo, useState } from 'react';
import type { DecisionRequest } from '@arbio-station/api-client';
import type { DecisionCard } from '@arbio-station/tickets';
import { Button } from '../ui/Button';
import { Divider } from '../ui/Divider';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { StatusDot, type DotTone } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';
import { type CardResult, confirmSelected, errorText, orderCards, resultsByCard, staff, teamLabel, when } from './api';
import { useLoad } from './StaffApp';

export const PRIORITY_TONE: Record<string, DotTone> = { urgent: 'red', high: 'amber', medium: 'ink', low: 'ring' };

export function Sources({ sources }: { sources: readonly { file: string; id: string; note?: string | null }[] }) {
  if (sources.length === 0) return null;
  return <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]"> · {sources.map(s => `${s.file}${s.id ? ` ${s.id}` : ''}`).join(', ')}</span>;
}

const approverText = (a: DecisionCard['requiredApprover']) =>
  a.kind === 'none' ? 'anyone' : a.kind === 'team' ? teamLabel(a.team) : a.kind === 'team_lead' ? `lead, ${teamLabel(a.team)}` : 'FinOps + a senior';

export default function Inbox() {
  const { data, error, reload } = useLoad(() => staff.inbox(), []);
  const cards = useMemo(() => orderCards(data?.cards ?? []), [data]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Map<string, CardResult>>(new Map());
  const [busy, setBusy] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  const merge = (m: Map<string, CardResult>) => setResults(prev => new Map([...prev, ...m]));
  const decide = async (d: DecisionRequest) => {
    try { merge(resultsByCard((await staff.decide(d)).results)); }
    catch (e) { merge(new Map([[d.cardId, { ok: false, message: errorText(e) }]])); }
    reload();
  };
  const batch = () => {
    setBusy(true); setBatchError(null);
    confirmSelected(staff, cards, selected).then(m => { merge(m); setSelected(new Set()); }, (e: unknown) => setBatchError(errorText(e)))
      .finally(() => { setBusy(false); reload(); });
  };
  const toggle = (id: string) => setSelected(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const done = [...results.entries()].filter(([id]) => !cards.some(c => c.id === id));

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40">Inbox</h1>
      <p className="ark-t-display-14 mt-2 text-[var(--ark-text-subtle)]">Most urgent first. Read, then confirm in one tap.</p>
      {selected.size > 0 && (
        <div className="sticky top-0 z-10 mt-6 flex items-center gap-4 bg-[var(--ark-background)] py-3">
          <Button onClick={batch} disabled={busy}>{busy ? 'Confirming' : `Confirm ${selected.size} selected`}</Button>
          <TextLink muted onClick={() => setSelected(new Set())}>Clear</TextLink>
          {batchError && <span role="alert" className="ark-t-display-14 text-red">{batchError}</span>}
        </div>
      )}
      {error && !data && <ErrorState message={error} onRetry={reload} />}
      {!data && !error && <Loading />}
      {data && cards.length === 0 && <EmptyState title="Nothing to decide" body="New cards appear here as soon as the agent proposes something your team may decide." />}
      <ul className="m-0 mt-8 flex list-none flex-col p-0">
        {cards.map(c => (
          <li key={c.id}>
            <Card card={c} selected={selected.has(c.id)} onToggle={() => toggle(c.id)} result={results.get(c.id)} onDecide={decide} />
            <Divider />
          </li>
        ))}
      </ul>
      {done.length > 0 && (
        <section aria-label="Decided" className="mt-10 flex flex-col gap-2">
          <h2 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">Decided just now</h2>
          {done.map(([id, r]) => <ResultLine key={id} id={id} result={r} />)}
        </section>
      )}
    </div>
  );
}

function ResultLine({ id, result }: { id?: string; result: CardResult }) {
  if (!result.ok) return <p role="alert" className="ark-t-display-14 text-red">{id ? `${id}: ` : ''}{result.message}</p>;
  return (
    <div className="ark-t-display-14">
      <p className="flex items-center gap-2"><StatusDot tone="ink" />{id ? `${id}: ` : ''}Done.</p>
      {result.denials.map(d => <p key={d.rule} className="flex items-center gap-2 text-[var(--ark-text-subtle)]"><StatusDot tone="amber" />Needs someone else ({d.rule}): {d.reason}</p>)}
    </div>
  );
}

function Card({ card: c, selected, onToggle, result, onDecide }: {
  card: DecisionCard; selected: boolean; onToggle(): void; result?: CardResult; onDecide(d: DecisionRequest): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const go = (d: DecisionRequest) => { setBusy(true); void onDecide(d).finally(() => setBusy(false)); };
  const overdue = c.deadline ? Date.parse(c.deadline) < Date.now() : false;

  return (
    <article className="flex gap-4 py-6">
      <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Select ${c.title}`} className="mt-2 size-4 accent-[var(--ark-text-default)]" />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="ark-t-mono-11uc flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--ark-text-subtle)]">
          <span className="inline-flex items-center gap-1.5 text-[var(--ark-text-default)]"><StatusDot tone={PRIORITY_TONE[c.priority] ?? 'ink'} halo={c.priority === 'urgent'} />{c.priority}</span>
          <span className={overdue ? 'text-red' : ''}>Deadline {when(c.deadline)}</span>
          <span>Decides: {approverText(c.requiredApprover)}</span>
          <TextLink muted to={`/staff/tickets/${encodeURIComponent(c.ticketId)}`}>{c.ticketId}</TextLink>
          {c.buildingId && <TextLink muted to={`/staff/buildings/${encodeURIComponent(c.buildingId)}`}>Building</TextLink>}
        </p>
        <h2 className="ark-t-display-20">{c.title}</h2>
        <p className="ark-t-display-16 line-clamp-2 text-[var(--ark-text-subtle)]">{c.summary}</p>
        <p className="ark-t-display-16"><span className="text-[var(--ark-text-subtle)]">Recommended: </span>{c.recommended.label}</p>
        {c.reasons.length > 0 && (
          <ul className="ark-t-display-14 m-0 flex list-none flex-col gap-1 p-0">
            {c.reasons.map(r => <li key={r.code}>Why: {r.text}<Sources sources={r.sources} /></li>)}
          </ul>
        )}
        {[...c.consequences, ...c.recommended.consequences].length > 0 && (
          <ul className="ark-t-display-14 m-0 flex list-none flex-col gap-1 p-0 text-[var(--ark-text-subtle)]">
            {[...new Set([...c.consequences, ...c.recommended.consequences])].map(x => <li key={x}>Then: {x}</li>)}
          </ul>
        )}
        <div className="ark-t-display-14 flex flex-wrap items-center gap-x-5 gap-y-3 pt-1">
          <Button onClick={() => go({ cardId: c.id, outcome: 'confirm' })} disabled={busy}>Confirm</Button>
          {c.alternatives.length > 0 && <TextLink onClick={() => setMore(m => !m)}>{more ? 'Hide alternatives' : `Alternatives (${c.alternatives.length})`}</TextLink>}
          <TextLink muted onClick={() => setRejecting(r => !r)}>Reject</TextLink>
        </div>
        {more && (
          <ul className="ark-t-display-14 m-0 flex list-none flex-col gap-3 p-0">
            {c.alternatives.map(a => (
              <li key={a.id} className="flex flex-col gap-1">
                <TextLink disabled={busy} onClick={() => go({ cardId: c.id, outcome: 'choose_alternative', optionId: a.id })}>{a.label}</TextLink>
                {a.consequences.map(x => <span key={x} className="text-[var(--ark-text-subtle)]">Then: {x}</span>)}
              </li>
            ))}
          </ul>
        )}
        {rejecting && (
          <form className="ark-t-display-14 flex flex-wrap items-center gap-3" onSubmit={e => { e.preventDefault(); if (reason.trim()) go({ cardId: c.id, outcome: 'reject', reason: reason.trim() }); }}>
            <input required aria-label="Reason" placeholder="Reason (required)" value={reason} onChange={e => setReason(e.target.value)} maxLength={1000}
              className="ark-focusable min-w-[16rem] flex-1 border-0 border-b border-[var(--ark-divider-strong)] bg-transparent py-1" />
            <TextLink disabled={busy || !reason.trim()} onClick={() => reason.trim() && go({ cardId: c.id, outcome: 'reject', reason: reason.trim() })}>Send reject</TextLink>
          </form>
        )}
        {result && <ResultLine result={result} />}
      </div>
    </article>
  );
}
