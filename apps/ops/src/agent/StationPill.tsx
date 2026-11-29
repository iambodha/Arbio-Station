import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ErrorState, Loading, Sheet } from '@arbio-station/ui';
import { useInbox } from '../decisions/InboxProvider';
import { useResource } from '../data/useResource';
import { stamp } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { useNotices } from '../live/StreamProvider';
import { errorMessage } from '../ui/errors';
import { type ActivityItem, type ActivityKind, agentApi } from './api';
import { StationMark } from './StationMark';

const KIND_KEY: Record<ActivityKind, MessageKey> = {
  auto_done: 'activity.auto_done',
  proposed: 'activity.proposed',
  confirmed: 'activity.confirmed',
  changed: 'activity.changed',
  rejected: 'activity.rejected',
  learned: 'activity.learned',
  opened: 'activity.opened',
};

function ActivityList({ onNavigate }: { onNavigate(): void }) {
  const t = useT();
  const loc = useLocale();
  const res = useResource(() => agentApi.activity(30), []);
  if (res.error && !res.data) return <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} />;
  if (!res.data) return <Loading />;
  if (res.data.items.length === 0) return <p className="m-0 text-[14px] text-[var(--ark-text-subtle)]">{t('activity.empty')}</p>;
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0">
      {res.data.items.map((a: ActivityItem) => (
        <li key={a.id} className="flex gap-3 py-2">
          <span className="pt-0.5">{a.actor.type === 'agent' ? <StationMark size={18} /> : <i aria-hidden className="mt-1.5 inline-block h-2 w-2 rounded-full bg-[var(--ark-divider-strong)]" />}</span>
          <div className="min-w-0 flex-1 text-[14px] leading-[1.45]">
            <p className="m-0">{a.text}</p>
            <p className="m-0 mt-0.5 text-[13px] text-[var(--ark-text-subtle)]">
              <time dateTime={a.at}>{stamp(a.at, loc)}</time> · {t(KIND_KEY[a.kind] ?? 'activity.proposed')}
              {a.actor.type !== 'agent' && ` · ${a.actor.name}`}
              {a.ticketId && (
                <>
                  {' · '}
                  <Link to={`/t/${encodeURIComponent(a.ticketId)}`} onClick={onNavigate} className="ark-focusable underline underline-offset-4">
                    {a.ticketTitle ?? t('activity.openTicket')}
                  </Link>
                </>
              )}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * Station as a small pill in the top bar ("● Station · 3 need you"). It opens the activity
 * sheet: what Station did on its own today, then the feed. The summary is optional: when the API
 * has no `/agent/summary`, the pill still shows what needs you.
 */
export function StationPill() {
  const t = useT();
  const inbox = useInbox();
  const res = useResource(() => agentApi.summary(), []);
  const [open, setOpen] = useState(false);
  useNotices(
    (ns) => {
      if (ns.some((n) => n.resource === 'ticket' || n.resource === 'policy')) void res.reload();
    },
    () => void res.reload(),
    2000,
  );
  useEffect(() => {
    const id = setInterval(() => void res.reload(), 120_000);
    return () => clearInterval(id);
  }, [res.reload]);

  const s = res.data;
  const need = inbox.cards ? inbox.ticketIds.size : (s?.waitingForYou ?? 0);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={s ? t('strip.handled', { n: s.autoHandledToday }) : t('activity.title')}
        className="ark-focusable inline-flex h-8 shrink-0 items-center gap-2 rounded-full px-3 text-[13px] shadow-[inset_0_0_0_1px_var(--ark-divider-medium)] hover:bg-[var(--ark-background-tint)]"
      >
        <i aria-hidden className={`inline-block h-2 w-2 rounded-full bg-[var(--ark-brand)] ${need > 0 ? 'shadow-[0_0_0_3px_color-mix(in_srgb,var(--ark-brand)_45%,transparent)]' : ''}`} />
        <span className="font-medium">{t('who.station')}</span>
        <span className="text-[var(--ark-text-subtle)] max-sm:hidden">· {need > 0 ? t('strip.needYou', { n: need }) : t('pill.onIt')}</span>
        {need > 0 && <span className="text-[var(--ark-text-subtle)] sm:hidden">{need}</span>}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={t('activity.title')}>
        <div className="flex flex-col gap-5">
          {s && (
            <div className="grid grid-cols-2 gap-2">
              <Stat value={String(s.autoHandledToday)} label={t('pill.doneAlone')} />
              <Stat value={String(need)} label={t('pill.needYou')} />
              {s.confirmedRate7d !== null && s.proposals7d > 0 && <Stat value={`${Math.round(s.confirmedRate7d * 100)}%`} label={t('pill.confirmedWeek')} />}
              {s.learnedRules > 0 && <Stat value={String(s.learnedRules)} label={t('pill.learned')} />}
            </div>
          )}
          {need > 0 && (
            <Link to="/?view=needs_you" onClick={() => setOpen(false)} className="ark-focusable self-start rounded-sm text-[14px] font-medium underline decoration-[var(--ark-brand)] decoration-2 underline-offset-4">
              {t('pill.seeNeeds', { n: need })}
            </Link>
          )}
          <ActivityList onNavigate={() => setOpen(false)} />
        </div>
      </Sheet>
    </>
  );
}

export function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-[14px] bg-[var(--ark-background-tint)] px-3.5 py-3">
      <span className="ark-t-display-24 tabular-nums">{value}</span>
      <span className="text-[13px] text-[var(--ark-text-subtle)]">{label}</span>
    </div>
  );
}
