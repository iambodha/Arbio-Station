import { useEffect } from 'react';
import { Link, useParams } from 'react-router';
import type { BuildingView, Priority } from '@arbio-station/tickets';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { staff } from '../api';
import { useDirectory } from '../data/directory';
import { useResource } from '../data/useResource';
import { dateTime, label, teamLabel } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { useNotices } from '../live/StreamProvider';
import { touchesBuildings } from '../live/targeting';
import { h2, NextActorChip, PriorityChip, StatusChip } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import type { CaseStatus } from '@arbio-station/tickets';

const PRIORITY_ORDER: readonly Priority[] = ['urgent', 'high', 'medium', 'low'];
export const openCount = (b: BuildingView): number => PRIORITY_ORDER.reduce((n, p) => n + b.openTickets[p].length, 0);
const page = 'mx-auto flex w-full max-w-[960px] flex-col gap-4 overflow-auto px-4 py-6';
const link = 'ark-focusable underline-offset-4 hover:underline';

export function BuildingList() {
  const t = useT();
  const res = useResource(() => staff().buildings(), []);
  useNotices(
    (ns) => {
      if (ns.some(touchesBuildings)) void res.reload();
    },
    () => void res.reload(),
    1500,
  );
  useEffect(() => {
    document.title = `${t('nav.buildings')} · ${t('app.title')}`;
  }, [t]);
  return (
    <section aria-labelledby="buildings-title" className={page}>
      <h1 id="buildings-title" className="ark-t-display-32 m-0">{t('buildings.title')}</h1>
      {res.error && !res.data ? <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} /> : null}
      {!res.data && !res.error && <Loading />}
      {res.data && res.data.buildings.length === 0 && <EmptyState title={t('buildings.empty')} />}
      {res.data && res.data.buildings.length > 0 && (
        <table className="w-full border-separate border-spacing-0 text-[13px]" aria-label={t('buildings.title')}>
          <thead>
            <tr className="font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">
              {(['buildings.name', 'buildings.city', 'buildings.occupied', 'buildings.free', 'buildings.open', 'buildings.urgent'] as const).map((k) => (
                <th key={k} scope="col" className="border-b border-[var(--ark-divider)] px-2.5 py-2 text-left font-normal">{t(k)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {res.data.buildings.map((b) => (
              <tr key={b.buildingId}>
                <td className="border-b border-[var(--ark-divider)] px-2.5 py-2">
                  <Link className={`${link} font-medium`} to={`/buildings/${encodeURIComponent(b.buildingId)}`}>{b.name}</Link>
                  <span className="block text-[var(--ark-text-subtle)]">{b.propertyName}</span>
                </td>
                <td className="border-b border-[var(--ark-divider)] px-2.5 py-2">{b.city}</td>
                <td className="border-b border-[var(--ark-divider)] px-2.5 py-2 font-mono">{b.occupancy.occupiedNow}/{b.occupancy.totalUnits}</td>
                <td className="border-b border-[var(--ark-divider)] px-2.5 py-2 font-mono">{b.freeUnitIdsNow.length}</td>
                <td className="border-b border-[var(--ark-divider)] px-2.5 py-2 font-mono">{openCount(b)}</td>
                <td className="border-b border-[var(--ark-divider)] px-2.5 py-2">
                  {b.openTickets.urgent.length > 0 ? <span className="rounded bg-[var(--ark-red)] px-1.5 font-mono text-[11px] text-white">{b.openTickets.urgent.length}</span> : <span className="text-[var(--ark-text-subtle)]">0</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function BuildingDetail() {
  const t = useT();
  const loc = useLocale();
  const dir = useDirectory();
  const { buildingId = '' } = useParams();
  const res = useResource(() => staff().building(buildingId), [buildingId]);
  useNotices(
    (ns) => {
      if (ns.some(touchesBuildings)) void res.reload();
    },
    () => void res.reload(),
    1500,
  );
  useEffect(() => {
    if (res.data) document.title = `${res.data.name} · ${t('app.title')}`;
  }, [res.data, t]);
  if (res.error && !res.data) return <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} />;
  if (!res.data) return <Loading />;
  const b = res.data;
  const unitName = new Map(b.units.map((u) => [u.unitId, u.name]));
  const day = (d: string) => new Intl.DateTimeFormat(loc === 'de' ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));

  return (
    <section aria-labelledby="building-title" className={page}>
      <Link className={`${link} text-[13px] text-[var(--ark-text-subtle)]`} to="/buildings">← {t('buildings.title')}</Link>
      <div>
        <h1 id="building-title" className="ark-t-display-32 m-0">{b.name}</h1>
        <p className="m-0 mt-1 text-[13px] text-[var(--ark-text-subtle)]">{b.propertyName}, {b.city} · {t('buildings.asOf', { when: dateTime(b.generatedAt, loc) })}</p>
      </div>

      <div>
        <h2 className={h2}>{t('buildings.occupancy')}</h2>
        <p className="m-0 text-[15px]">{t('buildings.occupancyLine', { occupied: b.occupancy.occupiedNow, total: b.occupancy.totalUnits, free: b.freeUnitIdsNow.length })}</p>
        <div className="mt-2 overflow-x-auto">
          <table className="border-separate border-spacing-0 text-[13px]" aria-label={t('buildings.next7')}>
            <thead>
              <tr className="font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">
                <th scope="col" className="px-2 py-1 text-left font-normal">{t('buildings.unit')}</th>
                {b.occupancy.next7Days.map((d) => (
                  <th key={d.date} scope="col" className="px-2 py-1 font-normal">{day(d.date)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.units.map((u) => (
                <tr key={u.unitId}>
                  <th scope="row" className="whitespace-nowrap px-2 py-1 text-left font-normal">
                    {u.name}
                    {u.nextArrival && <span className="block text-[11px] text-[var(--ark-text-subtle)]">{t('buildings.nextArrival', { when: dateTime(u.nextArrival.checkInAt, loc) })}</span>}
                  </th>
                  {u.next7Days.map((d) => (
                    <td key={d.date} className="px-2 py-1 text-center">
                      <span aria-label={d.occupied ? t('buildings.occupiedCell') : t('buildings.freeCell')} className={`inline-block h-2.5 w-2.5 rounded-full ${d.occupied ? 'bg-[var(--ark-text-default)]' : 'border-[1.5px] border-[var(--ark-divider-strong)]'}`} />
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="text-[var(--ark-text-subtle)]">
                <th scope="row" className="px-2 py-1 text-left font-normal">{t('buildings.freeTotal')}</th>
                {b.occupancy.next7Days.map((d) => (
                  <td key={d.date} className="px-2 py-1 text-center font-mono">{d.free}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h2 className={h2}>{t('buildings.whoNext')}</h2>
        {b.nextActors.length === 0 && <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('buildings.nobody')}</p>}
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[13px]">
          {b.nextActors.map((n) => (
            <li key={`${n.actor.kind}:${n.actor.id}`} className="flex flex-wrap items-center gap-2">
              <NextActorChip actor={n.actor} names={dir.names} withReason />
              <span className="text-[var(--ark-text-subtle)]">·</span>
              {n.ticketIds.map((id) => (
                <Link key={id} className={`${link} font-mono text-[11px]`} to={`/tickets/${encodeURIComponent(id)}`}>{id}</Link>
              ))}
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h2 className={h2}>{t('buildings.openTickets', { n: openCount(b) })}</h2>
        {openCount(b) === 0 && <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('buildings.noOpen')}</p>}
        <ul className="m-0 flex list-none flex-col p-0">
          {PRIORITY_ORDER.flatMap((p) => b.openTickets[p]).map((tk) => (
            <li key={tk.id} className="flex flex-col gap-0.5 border-b border-[var(--ark-divider)] py-2 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <PriorityChip p={tk.priority} />
                <StatusChip s={tk.status as CaseStatus} />
                <Link className={`${link} font-medium`} to={`/tickets/${encodeURIComponent(tk.id)}`}>{tk.title}</Link>
              </div>
              <div className="text-[var(--ark-text-subtle)]">
                {label(t, 'kind', tk.ticketKind)} · {teamLabel(t, tk.owningTeam)} · {tk.assignee ? dir.names.get(tk.assignee) ?? tk.assignee : t('sheet.unassigned')} · {t('case.due', { when: dateTime(tk.dueAt, loc) })}
                {tk.unitIds.length > 0 && ` · ${tk.unitIds.map((id) => unitName.get(id) ?? id).join(', ')}`}
              </div>
              {(tk.priorityReasons ?? []).map((r) => (
                <div key={r}>{t('buildings.priorityBecause', { reason: r })}</div>
              ))}
              <div className="flex items-center gap-1">{t('case.next')}: <NextActorChip actor={tk.nextActor} names={dir.names} withReason /></div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
