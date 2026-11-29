import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { ConversationSummary } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { Radio } from 'lucide-react';
import { staff } from '../api';
import { useResource } from '../data/useResource';
import { ago, label } from '../i18n/format';
import { useT } from '../i18n/i18n';
import { useNotices } from '../live/StreamProvider';
import { planConversationRefresh } from '../live/targeting';
import { btn } from '../ui/chips';
import { errorMessage } from '../ui/errors';

/** Replace (or drop, once ended) one conversation of the active list. */
export function applyConversation(list: readonly ConversationSummary[], c: ConversationSummary): ConversationSummary[] {
  if (c.status !== 'active') return list.filter((x) => x.conversationId !== c.conversationId);
  return list.some((x) => x.conversationId === c.conversationId) ? list.map((x) => (x.conversationId === c.conversationId ? c : x)) : [c, ...list];
}

/** Live: every active guest voice or chat session, updated over the stream. */
export default function LiveList() {
  const t = useT();
  const res = useResource(() => staff().conversations({ active: true }), []);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    document.title = `${t('nav.live')} · ${t('app.title')}`;
  }, [t]);
  const list = useMemo(() => [...(res.data?.data ?? [])], [res.data]);
  const shown = useMemo(() => new Set(list.map((c) => c.conversationId)), [list]);

  useNotices(
    (ns) => {
      let full = false;
      const one = new Set<string>();
      for (const n of ns) {
        const p = planConversationRefresh(n, shown);
        if (p.kind === 'list') full = true;
        else if (p.kind === 'one') one.add(p.conversationId);
      }
      if (full) {
        void res.reload();
        return;
      }
      for (const id of one) {
        staff()
          .conversation(id)
          .then(
            (c) => res.setData((prev) => (prev ? { ...prev, data: applyConversation(prev.data, c) } : prev)),
            () => void res.reload(),
          );
      }
    },
    () => void res.reload(),
  );

  return (
    <section aria-labelledby="live-title" className="mx-auto flex w-full max-w-[880px] flex-col gap-5 px-4 py-8 sm:px-6">
      <div>
        <h1 id="live-title" className="ark-t-display-24 m-0">{t('live.title')}</h1>
        <p className="ark-t-display-14 m-0 mt-1 text-[var(--ark-text-subtle)]">{t('live.intro')}</p>
      </div>
      {res.error && !res.data ? <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} /> : null}
      {!res.data && !res.error && <Loading />}
      {res.data && list.length === 0 && <EmptyState title={t('live.emptyTitle')} body={t('live.emptyBody')} />}
      <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t('live.title')}>
        {list.map((c) => (
          <li key={c.conversationId} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-[12px] border border-[var(--ark-divider-medium)] px-3.5 py-3 text-[13px]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <i aria-hidden className="inline-block h-2 w-2 rounded-full bg-[var(--ark-red)] motion-safe:animate-pulse" />
              {c.guestName ?? t('live.unknownGuest')}
            </span>
            <span className="text-[var(--ark-text-subtle)]">{label(t, 'channel', c.channel)}</span>
            {c.language && <span className="font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">{c.language}</span>}
            <span className="text-[var(--ark-text-subtle)]">{t('live.since', { ago: ago(c.startedAt, now, t) })}</span>
            <span>{c.handledBy.kind === 'ai' ? t('live.handledByAi') : t('live.handledBy', { name: c.handledBy.name })}</span>
            {c.ticketIds.map((id, i) => (
              <Link key={id} className="ark-focusable underline underline-offset-4" to={`/t/${encodeURIComponent(id)}`}>{c.ticketIds.length > 1 ? `${t('activity.openTicket')} ${i + 1}` : t('activity.openTicket')}</Link>
            ))}
            <span className="flex-1" />
            <Link className={btn} to={`/live/${encodeURIComponent(c.conversationId)}`}>
              <Radio size={13} aria-hidden /> {t('live.watch')}
            </Link>
            {c.summary && <p className="m-0 basis-full text-[var(--ark-text-subtle)]">{c.summary}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
