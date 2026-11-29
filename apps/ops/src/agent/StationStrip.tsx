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
  if (res.data.items.length === 0) return <p className="ark-t-display-14 m-0 text-[var(--ark-text-subtle)]">{t('activity.empty')}</p>;
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {res.data.items.map((a: ActivityItem) => (
        <li key={a.id} className="flex gap-3 border-b border-[var(--ark-divider)] py-3 last:border-b-0">
          <span className="pt-0.5">{a.actor.type === 'agent' ? <StationMark size={18} /> : <i aria-hidden className="mt-1.5 inline-block h-2 w-2 rounded-full bg-[var(--ark-divider-strong)]" />}</span>
          <div className="min-w-0 flex-1 text-[13px] leading-[1.45]">
            <p className="m-0">{a.text}</p>
            <p className="m-0 mt-0.5 text-[12px] text-[var(--ark-text-subtle)]">
              <time dateTime={a.at}>{stamp(a.at, loc)}</time> · {t(KIND_KEY[a.kind] ?? 'activity.proposed')}
              {a.actor.type !== 'agent' && ` · ${a.actor.name}`}
              {a.ticketId && (
                <>
                  {' · '}
                  <Link to={`/tickets/${encodeURIComponent(a.ticketId)}`} onClick={onNavigate} className="ark-focusable underline underline-offset-4">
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
 * One calm line under the nav: what Station did on its own today and what needs a person.
 * Hidden when the API has no `/agent/summary` (or it fails): it is a convenience, never an error.
 */
export function StationStrip() {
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
  if (!s) return null;
  const need = inbox.cards ? inbox.cards.length : s.waitingForYou;
  return (
    <div className="flex min-h-10 shrink-0 items-center gap-2.5 border-b border-[var(--ark-divider)] bg-[var(--ark-background-secondary)] px-4 py-2 text-[13px] sm:px-6">
      <StationMark size={18} />
      <p className="m-0 min-w-0 flex-1 text-[var(--ark-text-subtle)]">
        <span className="text-[var(--ark-text-default)]">{t('strip.handled', { n: s.autoHandledToday })}</span>
        {' · '}
        {need > 0 ? (
          <Link to="/" className="ark-focusable rounded-sm font-medium text-[var(--ark-text-default)] underline decoration-[var(--ark-brand)] decoration-2 underline-offset-4">
            {t('strip.needYou', { n: need })}
          </Link>
        ) : (
          <span>{t('strip.nothingNeedsYou')}</span>
        )}
        {s.confirmedRate7d !== null && s.proposals7d > 0 && (
          <span className="max-md:hidden"> · {t('strip.confirmedRate', { pct: Math.round(s.confirmedRate7d * 100) })}</span>
        )}
      </p>
      <button type="button" onClick={() => setOpen(true)} className="ark-focusable shrink-0 rounded-sm text-[var(--ark-text-subtle)] underline decoration-[var(--ark-divider-strong)] underline-offset-4 hover:text-[var(--ark-text-default)]">
        {t('strip.seeActivity')}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={t('activity.title')}>
        <ActivityList onNavigate={() => setOpen(false)} />
      </Sheet>
    </div>
  );
}
