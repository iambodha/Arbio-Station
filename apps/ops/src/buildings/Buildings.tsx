import { useEffect } from 'react';
import { Link, useParams } from 'react-router';
import type { BuildingView, Priority } from '@arbio-station/tickets';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { staff } from '../api';
import { useDirectory } from '../data/directory';
import { useResource } from '../data/useResource';
import { dateTime, teamLabel } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { useNotices } from '../live/StreamProvider';
import { touchesBuildings } from '../live/targeting';
import { h2, NextActorChip, PriorityChip, StatusChip } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import type { CaseStatus } from '@arbio-station/tickets';

const PRIORITY_ORDER: readonly Priority[] = ['urgent', 'high', 'medium', 'low'];
export const openCount = (b: BuildingView): number => PRIORITY_ORDER.reduce((n, p) => n + b.openTickets[p].length, 0);
const page = 'mx-auto flex w-full max-w-[880px] flex-col gap-8 px-4 py-8 sm:px-6';
const link = 'ark-focusable rounded-sm underline-offset-4 hover:underline';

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
      <h1 id="buildings-title" className="ark-t-display-24 m-0">{t('buildings.title')}</h1>
      {res.error && !res.data ? <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} /> : null}
      {!res.data && !res.error && <Loading />}
      {res.data && res.data.buildings.length === 0 && <EmptyState title={t('buildings.empty')} />}
      {res.data && res.data.buildings.length > 0 && (
        <table className="w-full border-separate border-spacing-0 text-[13px]" aria-label={t('buildings.title')}>
          <thead>
            <tr className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">
              {(['buildings.name', 'buildings.city', 'buildings.occupied', 'buildings.free', 'buildings.open', 'buildings.urgent'] as const).map((k) => (
                <th key={k} scope="col" className="border-b border-[var(--ark-divider)] px-3 py-3 text-left font-normal">{t(k)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {res.data.buildings.map((b) => (
              <tr key={b.buildingId}>
                <td className="border-b border-[var(--ark-divider)] px-3 py-3">
                  <Link className={`${link} font-medium`} to={`/buildings/${encodeURIComponent(b.buildingId)}`}>{b.name}</Link>
                  <span className="block text-[var(--ark-text-subtle)]">{b.propertyName}</span>
                </td>
                <td className="border-b border-[var(--ark-divider)] px-3 py-3">{b.city}</td>
                <td className="border-b border-[var(--ark-divider)] px-3 py-3 font-mono">{b.occupancy.occupiedNow}/{b.occupancy.totalUnits}</td>
                <td className="border-b border-[var(--ark-divider)] px-3 py-3 font-mono">{b.freeUnitIdsNow.length}</td>
                <td className="border-b border-[var(--ark-divider)] px-3 py-3 font-mono">{openCount(b)}</td>
                <td className="border-b border-[var(--ark-divider)] px-3 py-3">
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
  const ticketTitle = new Map(PRIORITY_ORDER.flatMap((p) => b.openTickets[p]).map((tk) => [tk.id, tk.title]));
  const day = (d: string) => new Intl.DateTimeFormat(loc === 'de' ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));

  return (
    <section aria-labelledby="building-title" className={page}>
      <Link className={`${link} text-[13px] text-[var(--ark-text-subtle)]`} to="/buildings">← {t('buildings.title')}</Link>
      <div>
        <h1 id="building-title" className="ark-t-display-24 m-0">{b.name}</h1>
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
              {n.ticketIds.map((id, i) => (
                <span key={id}>
                  {i > 0 && <span className="text-[var(--ark-text-subtle)]">, </span>}
                  <Link className={`${link} underline`} to={`/tickets/${encodeURIComponent(id)}`}>{ticketTitle.get(id) ?? t('activity.openTicket')}</Link>
                </span>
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
            <li key={tk.id} className="flex flex-col gap-1 border-b border-[var(--ark-divider)] py-3 text-[13px] last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                <PriorityChip p={tk.priority} />
                <StatusChip s={tk.status as CaseStatus} />
                <Link className={`${link} font-medium`} to={`/tickets/${encodeURIComponent(tk.id)}`}>{tk.title}</Link>
              </div>
              <div className="text-[var(--ark-text-subtle)]">
                {teamLabel(t, tk.owningTeam)} · {tk.assignee ? dir.names.get(tk.assignee) ?? tk.assignee : t('sheet.unassigned')} · {t('case.due', { when: dateTime(tk.dueAt, loc) })}
                {tk.unitIds.length > 0 && ` · ${tk.unitIds.map((id) => unitName.get(id) ?? id).join(', ')}`}
              </div>
              {(tk.priorityReasons ?? [])[0] && <div className="text-[var(--ark-text-subtle)]">{t('buildings.priorityBecause', { reason: (tk.priorityReasons ?? [])[0] ?? '' })}</div>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
