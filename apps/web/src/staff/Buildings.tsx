import { useParams } from 'react-router';
import type { BuildingView } from '@arbio-station/tickets';
import { Divider } from '../ui/Divider';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';
import { PRIORITY_ORDER, staff, teamLabel, when } from './api';
import { PRIORITY_TONE, Sources } from './Inbox';
import { useLoad } from './StaffApp';
import { ActorLine } from './TicketTree';

const openCount = (b: BuildingView) => PRIORITY_ORDER.reduce((n, p) => n + b.openTickets[p].length, 0);

export function BuildingList() {
  const { data, error, reload } = useLoad(() => staff.buildings(), []);
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40">Buildings</h1>
      {data.buildings.length === 0 && <EmptyState title="No buildings" />}
      <ul className="m-0 mt-8 flex list-none flex-col p-0">
        {data.buildings.map(b => (
          <li key={b.buildingId}>
            <div className="flex flex-col gap-1 py-4">
              <TextLink to={`/staff/buildings/${encodeURIComponent(b.buildingId)}`} className="ark-t-display-20 self-start">{b.name}</TextLink>
              <p className="ark-t-display-14 flex flex-wrap items-center gap-x-4 text-[var(--ark-text-subtle)]">
                <span>{b.propertyName}, {b.city}</span>
                <span>{b.occupancy.occupiedNow}/{b.occupancy.totalUnits} occupied</span>
                <span>{b.freeUnitIdsNow.length} free</span>
                <span className="inline-flex items-center gap-1.5">
                  {b.openTickets.urgent.length > 0 && <StatusDot tone="red" />}{openCount(b)} open{b.openTickets.urgent.length > 0 ? ` · ${b.openTickets.urgent.length} urgent` : ''}
                </span>
              </p>
            </div>
            <Divider />
          </li>
        ))}
      </ul>
    </div>
  );
}

const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

export function BuildingDetail() {
  const { buildingId = '' } = useParams();
  const { data: b, error, reload } = useLoad(() => staff.building(buildingId), [buildingId]);
  if (error && !b) return <ErrorState message={error} onRetry={reload} />;
  if (!b) return <Loading />;
  const unitName = new Map(b.units.map(u => [u.unitId, u.name]));

  return (
    <div className="flex flex-col">
      <p className="ark-t-display-14 mb-3"><TextLink muted to="/staff/buildings">← Buildings</TextLink></p>
      <h1 className="ark-t-display-40">{b.name}</h1>
      <p className="ark-t-display-14 mt-2 text-[var(--ark-text-subtle)]">{b.propertyName}, {b.city} · as of {when(b.generatedAt)}</p>

      <h2 className="ark-t-mono-11uc mt-10 text-[var(--ark-text-subtle)]">Occupancy</h2>
      <p className="ark-t-display-18 mt-2">{b.occupancy.occupiedNow} of {b.occupancy.totalUnits} occupied now · {b.freeUnitIdsNow.length} free{b.freeUnitIdsNow.length > 0 ? `: ${b.freeUnitIdsNow.map(id => unitName.get(id) ?? id).join(', ')}` : ''}</p>
      <table className="ark-t-display-14 mt-4 w-full border-collapse text-left">
        <thead><tr className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{b.occupancy.next7Days.map(d => <th key={d.date} className="py-1 font-normal">{day.format(new Date(`${d.date}T12:00:00Z`))}</th>)}</tr></thead>
        <tbody><tr>{b.occupancy.next7Days.map(d => <td key={d.date} className="py-1">{d.occupied}<span className="text-[var(--ark-text-subtle)]"> / {d.free} free</span></td>)}</tr></tbody>
      </table>
      <ul className="ark-t-display-14 m-0 mt-4 flex list-none flex-col p-0">
        {b.units.map(u => (
          <li key={u.unitId} className="flex flex-wrap items-center gap-x-3 py-1.5">
            <StatusDot tone={u.occupiedNow ? 'ink' : 'ring'} />
            <span className="w-40">{u.name}</span>
            <span className="text-[var(--ark-text-subtle)]">{u.occupiedNow ? 'occupied' : 'free'}{u.nextArrival ? ` · next arrival ${when(u.nextArrival.checkInAt)}` : ''}</span>
            <span aria-label="Next 7 nights" className="ml-auto flex gap-1">{u.next7Days.map(d => <StatusDot key={d.date} tone={d.occupied ? 'ink' : 'ring'} size={6} />)}</span>
          </li>
        ))}
      </ul>

      <h2 className="ark-t-mono-11uc mt-10 text-[var(--ark-text-subtle)]">Who acts next</h2>
      <ul className="ark-t-display-14 m-0 mt-2 flex list-none flex-col gap-2 p-0">
        {b.nextActors.length === 0 && <li className="text-[var(--ark-text-subtle)]">Nobody: no open tickets.</li>}
        {b.nextActors.map(n => (
          <li key={`${n.actor.kind}:${n.actor.id}`}>
            <ActorLine actor={n.actor} /> <span className="text-[var(--ark-text-subtle)]">· {n.ticketIds.map((id, i) => <span key={id}>{i > 0 && ', '}<TextLink muted to={`/staff/tickets/${encodeURIComponent(id)}`}>{id}</TextLink></span>)}</span>
          </li>
        ))}
      </ul>

      <h2 className="ark-t-mono-11uc mt-10 text-[var(--ark-text-subtle)]">Open tickets</h2>
      {PRIORITY_ORDER.map(p => b.openTickets[p].length > 0 && (
        <section key={p} aria-label={`${p} tickets`} className="mt-4">
          <h3 className="ark-t-display-16 flex items-center gap-2"><StatusDot tone={PRIORITY_TONE[p] ?? 'ink'} halo={p === 'urgent'} />{p} ({b.openTickets[p].length})</h3>
          <ul className="m-0 flex list-none flex-col p-0">
            {b.openTickets[p].map(t => {
              const reasons = (t as { priorityReasons?: { code: string; text: string; sources: { file: string; id: string }[] }[] }).priorityReasons ?? [];
              return (
                <li key={t.id}>
                  <div className="flex flex-col gap-1 py-3">
                    <TextLink to={`/staff/tickets/${encodeURIComponent(t.id)}`} className="ark-t-display-16 self-start">{t.title}</TextLink>
                    <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t.ticketKind} · {t.status} · {teamLabel(t.owningTeam)} · {t.assignee ?? 'unassigned'} · due {when(t.dueAt)}{t.unitIds.length ? ` · ${t.unitIds.map(id => unitName.get(id) ?? id).join(', ')}` : ''}</p>
                    {reasons.map(r => <p key={r.code} className="ark-t-display-14">Priority because: {r.text}<Sources sources={r.sources} /></p>)}
                    <p className="ark-t-display-14"><ActorLine actor={t.nextActor} /></p>
                  </div>
                  <Divider />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {openCount(b) === 0 && <p className="ark-t-display-14 mt-2 text-[var(--ark-text-subtle)]">No open tickets.</p>}
    </div>
  );
}
