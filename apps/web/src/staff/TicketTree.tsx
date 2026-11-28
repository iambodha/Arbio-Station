import { useState } from 'react';
import { useParams } from 'react-router';
import type { NextActor } from '@arbio-station/tickets';
import { Divider } from '../ui/Divider';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';
import { errorText, isLead, staff, teamLabel, when } from './api';
import { PRIORITY_TONE, Sources } from './Inbox';
import { GuestLinkTool, useLoad, useSession } from './StaffApp';

type Reason = { code: string; text: string; sources: { file: string; id: string; note?: string | null }[] };
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Priority reasons: `priorityReasons` when the API sends it (NEEDS), else the reasons of the ticket's proposals. */
function priorityReasons(t: Record<string, unknown>): Reason[] {
  // The API sends priorityReasons as plain strings (from PriorityChanged.reasons).
  const direct = Array.isArray(t.priorityReasons) ? t.priorityReasons.filter((r): r is string => typeof r === 'string') : [];
  if (direct.length > 0) return direct.map((text, i) => ({ code: `priority-${i}`, text, sources: [] }));
  const props = Array.isArray(t.proposals) ? (t.proposals as { reasons?: Reason[] }[]) : [];
  const seen = new Set<string>();
  return props.flatMap(p => p.reasons ?? []).filter(r => (seen.has(r.code) ? false : (seen.add(r.code), true)));
}

export function ActorLine({ actor }: { actor: NextActor | null }) {
  if (!actor) return <span className="text-[var(--ark-text-subtle)]">—</span>;
  const who = actor.kind === 'team' ? teamLabel(actor.id) : actor.kind === 'guest' ? 'The guest' : actor.id;
  return (
    <span>
      <span className="inline-flex items-center gap-1.5"><StatusDot tone={actor.kind === 'guest' ? 'lime' : 'amber'} />{who}</span>
      {actor.kind !== 'team' && actor.team && <span className="text-[var(--ark-text-subtle)]"> ({teamLabel(actor.team)})</span>}
      <span className="text-[var(--ark-text-subtle)]">: {actor.reason}{actor.dueAt ? ` · by ${when(actor.dueAt)}` : ''}</span>
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex flex-col gap-1 py-3 sm:flex-row sm:gap-6"><dt className="ark-t-mono-11uc w-36 shrink-0 pt-1 text-[var(--ark-text-subtle)]">{label}</dt><dd className="ark-t-display-16 m-0">{children}</dd></div>;
}

export default function TicketTree() {
  const { ticketId = '' } = useParams();
  const { actor: me } = useSession();
  const { data, error, reload } = useLoad(() => staff.ticket(ticketId), [ticketId]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const t = data.ticket;
  const owningTeam = str(t.owningTeam);
  const assignee = str(t.assignee);
  const blocking = (t.blockingChild as { id?: string } | null)?.id ?? null;
  const pending = t.pendingHandover as { toTeam?: string; toAssignee?: string | null; fromTeam?: string; reason?: string } | null;
  const reasons = priorityReasons(t);
  const mineTeam = owningTeam === me.team;
  const lead = isLead(me.roles);
  const rid = Array.isArray(t.affectedReservations) ? str((t.affectedReservations[0] as { reservationId?: unknown } | undefined)?.reservationId) : null;

  const act = (label: string, p: () => Promise<unknown>) => {
    setBusy(true); setMsg(null);
    p().then(() => setMsg(`${label}: done`), (e: unknown) => setMsg(`${label}: ${errorText(e)}`)).finally(() => { setBusy(false); reload(); });
  };
  const ask = (q: string) => window.prompt(q)?.trim() || null;

  return (
    <div className="flex flex-col">
      {data.parentId && <p className="ark-t-display-14 mb-3"><TextLink muted to={`/staff/tickets/${encodeURIComponent(data.parentId)}`}>↑ Parent {data.parentId}</TextLink></p>}
      <p className="ark-t-mono-11uc flex items-center gap-3 text-[var(--ark-text-subtle)]">
        <span className="inline-flex items-center gap-1.5 text-[var(--ark-text-default)]"><StatusDot tone={PRIORITY_TONE[str(t.priority) ?? ''] ?? 'ink'} />{str(t.priority)}</span>
        <span>{data.kind}</span><span>{str(t.status)}</span><span>{data.ticketId}</span>
      </p>
      <h1 className="ark-t-display-32 mt-2">{str(t.title) ?? data.ticketId}</h1>

      <dl className="m-0 mt-6 flex flex-col">
        <Row label="Next">{<ActorLine actor={data.nextActor} />}</Row><Divider />
        <Row label="Owner">{teamLabel(owningTeam)}</Row><Divider />
        <Row label="Assignee">{assignee ?? <span className="text-[var(--ark-text-subtle)]">nobody yet</span>}</Row><Divider />
        {pending && <><Row label="Handover">{`${teamLabel(pending.fromTeam)} → ${teamLabel(pending.toTeam)}${pending.toAssignee ? ` (${pending.toAssignee})` : ''}: ${pending.reason ?? ''}`}</Row><Divider /></>}
        <Row label="Due">{when(str(t.dueAt))}</Row><Divider />
        <Row label="Priority because">
          {reasons.length === 0 ? <span className="text-[var(--ark-text-subtle)]">No reasons recorded</span> : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">{reasons.map(r => <li key={r.code}>{r.text}<Sources sources={r.sources} /></li>)}</ul>
          )}
        </Row><Divider />
      </dl>

      <div className="ark-t-display-14 mt-6 flex flex-wrap gap-x-5 gap-y-3">
        {mineTeam && assignee !== me.staffId && (!assignee || lead) && <TextLink disabled={busy} onClick={() => act('Claim', () => staff.claim(data.ticketId))}>{assignee ? 'Take over' : 'Claim'}</TextLink>}
        {(assignee === me.staffId || (lead && assignee)) && <TextLink disabled={busy} onClick={() => { const r = ask('Why release it?'); if (r) act('Release', () => staff.release(data.ticketId, r)); }}>Release</TextLink>}
        {pending && (pending.toTeam === me.team || lead) && <>
          <TextLink disabled={busy} onClick={() => act('Accept handover', () => staff.accept(data.ticketId))}>Accept handover</TextLink>
          <TextLink disabled={busy} muted onClick={() => { const r = ask('Why decline?'); if (r) act('Decline handover', () => staff.decline(data.ticketId, r)); }}>Decline</TextLink>
        </>}
        {data.kind === 'case' && !data.parentId && <TextLink disabled={busy} muted onClick={() => act('Escalate to building incident', () => staff.escalate(data.ticketId))}>Escalate to building</TextLink>}
      </div>
      {msg && <p role="status" className="ark-t-display-14 mt-3 text-[var(--ark-text-subtle)]">{msg}</p>}
      {rid && <div className="mt-6"><GuestLinkTool reservationId={rid} /></div>}

      <h2 className="ark-t-mono-11uc mt-10 text-[var(--ark-text-subtle)]">Children ({data.children.length})</h2>
      <ul className="m-0 mt-3 flex list-none flex-col p-0">
        {data.children.map(ch => (
          <li key={ch.ticketId}>
            <div className={`flex flex-col gap-1 py-4 ${ch.ticketId === blocking ? 'border-l-2 border-[var(--ark-lime)] pl-3' : ''}`}>
              <p className="ark-t-mono-11uc flex flex-wrap items-center gap-3 text-[var(--ark-text-subtle)]">
                <span className="inline-flex items-center gap-1.5 text-[var(--ark-text-default)]"><StatusDot tone={PRIORITY_TONE[ch.priority] ?? 'ink'} />{ch.priority}</span>
                <span>{ch.kind}</span><span>{ch.status}</span>{ch.ticketId === blocking && <span className="text-[var(--ark-text-default)]">Blocking the parent</span>}
              </p>
              <TextLink to={`/staff/tickets/${encodeURIComponent(ch.ticketId)}`} className="ark-t-display-18 self-start">{ch.title}</TextLink>
              <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{teamLabel(ch.owningTeam)} · {ch.assignee ?? 'unassigned'} · due {when(ch.dueAt)}</p>
              <p className="ark-t-display-14"><ActorLine actor={ch.nextActor} /></p>
            </div>
            <Divider />
          </li>
        ))}
      </ul>
    </div>
  );
}
