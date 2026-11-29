import { useEffect, useMemo, useState } from 'react';
import type { DecisionRequest } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { staff } from '../api';
import { useResource } from '../data/useResource';
import { useT } from '../i18n/i18n';
import { useNotices } from '../live/StreamProvider';
import { touchesInbox } from '../live/targeting';
import { btnPrimary, btnQuiet, Spinner } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { type CardResult, confirmSelected, orderCards, resultsByCard } from './decide';
import { DecisionCardView, ResultLine } from './DecisionCardView';

/** Decision inbox: every card the operator may decide, most urgent first, batch confirm. */
export default function Inbox() {
  const t = useT();
  const res = useResource(() => staff().inbox(), []);
  const cards = useMemo(() => orderCards(res.data?.cards ?? []), [res.data]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Map<string, CardResult>>(new Map());
  const [busy, setBusy] = useState(false);
  const [batchError, setBatchError] = useState<unknown>(null);

  useEffect(() => {
    document.title = `${t('nav.decisions')} · ${t('app.title')}`;
  }, [t]);

  const ticketIds = useMemo(() => new Set(cards.map((c) => c.ticketId)), [cards]);
  useNotices(
    (notices) => {
      if (notices.some((n) => touchesInbox(n, ticketIds))) void res.reload();
    },
    () => void res.reload(),
  );

  // Cards that left the inbox drop out of the selection.
  useEffect(() => {
    setSelected((s) => {
      const ids = new Set(cards.map((c) => c.id));
      const next = new Set([...s].filter((id) => ids.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [cards]);

  const merge = (m: Map<string, CardResult>) => setResults((prev) => new Map([...prev, ...m]));
  const decide = async (d: DecisionRequest) => {
    try {
      merge(resultsByCard((await staff().decide(d)).results));
    } catch (e) {
      merge(new Map([[d.cardId, { ok: false, message: errorMessage(t, e) }]]));
    }
    void res.reload();
  };
  const batch = () => {
    setBusy(true);
    setBatchError(null);
    confirmSelected(staff(), cards, selected)
      .then(
        (m) => {
          merge(m);
          setSelected(new Set());
        },
        (e: unknown) => setBatchError(e),
      )
      .finally(() => {
        setBusy(false);
        void res.reload();
      });
  };
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const decidedGone = [...results.entries()].filter(([id]) => !cards.some((c) => c.id === id));

  return (
    <section aria-labelledby="inbox-title" className="mx-auto flex w-full max-w-[860px] flex-col gap-4 overflow-auto px-4 py-6">
      <div>
        <h1 id="inbox-title" className="ark-t-display-32 m-0">{t('decisions.title')}</h1>
        <p className="ark-t-display-14 m-0 mt-1 text-[var(--ark-text-subtle)]">{t('decisions.intro')}</p>
      </div>
      {cards.length > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-[var(--ark-divider)] bg-[var(--ark-background)] py-2.5">
          <label className="inline-flex items-center gap-1.5 text-[13px]">
            <input
              type="checkbox"
              className="ark-focusable"
              checked={selected.size === cards.length}
              ref={(el) => {
                if (el) el.indeterminate = selected.size > 0 && selected.size < cards.length;
              }}
              onChange={(e) => setSelected(e.target.checked ? new Set(cards.map((c) => c.id)) : new Set())}
            />
            {t('decisions.selectAll')}
          </label>
          <button type="button" className={btnPrimary} onClick={batch} disabled={busy || selected.size === 0}>
            {busy && <Spinner />}
            {t('decisions.confirmSelected', { n: selected.size })}
          </button>
          {selected.size > 0 && <button type="button" className={btnQuiet} onClick={() => setSelected(new Set())}>{t('decisions.clear')}</button>}
          {batchError ? <span role="alert" className="text-[13px] text-[var(--ark-red)]">{errorMessage(t, batchError)}</span> : null}
        </div>
      )}
      {res.error && !res.data ? <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} /> : null}
      {!res.data && !res.error && <Loading />}
      {res.data && cards.length === 0 && <EmptyState title={t('decisions.emptyTitle')} body={t('decisions.emptyBody')} />}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {cards.map((c) => (
          <li key={c.id}>
            <DecisionCardView card={c} selected={selected.has(c.id)} onToggle={() => toggle(c.id)} result={results.get(c.id)} onDecide={decide} />
          </li>
        ))}
      </ul>
      {decidedGone.length > 0 && (
        <section aria-label={t('decisions.decidedJustNow')} className="flex flex-col gap-2">
          <h2 className="m-0 font-mono text-[11px] uppercase text-[var(--ark-text-subtle)]">{t('decisions.decidedJustNow')}</h2>
          {decidedGone.map(([id, r]) => (
            <div key={id} className="flex gap-2 text-[13px]">
              <span className="font-mono text-[11px] text-[var(--ark-text-subtle)]">{id}</span>
              <ResultLine result={r} />
            </div>
          ))}
        </section>
      )}
    </section>
  );
}
