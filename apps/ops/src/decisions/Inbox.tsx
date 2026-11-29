import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { DecisionRequest, TicketRow } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading } from '@arbio-station/ui';
import { staff } from '../api';
import { StationMark } from '../agent/StationMark';
import { useT } from '../i18n/i18n';
import { useHotkeys } from '../shell/hotkeys';
import { ticketLine } from '../tickets/TicketSheet';
import { Spinner } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { headlineOf, isOneTap } from './cardText';
import { type CardResult, confirmSelected, resultsByCard } from './decide';
import { cardBtn, cardBtnPrimary, DecisionCardView, ResultLine, type CardContext } from './DecisionCardView';
import { useInbox } from './InboxProvider';

/** Ticket rows for the cards' "ticket · flat · guest" line. Children are fetched one by one. */
function useTicketRows(ticketIds: ReadonlySet<string>): ReadonlyMap<string, TicketRow> {
  const [rows, setRows] = useState<ReadonlyMap<string, TicketRow>>(new Map());
  const asked = useRef(new Set<string>());
  const key = [...ticketIds].sort().join(',');
  useEffect(() => {
    const missing = [...ticketIds].filter((id) => !asked.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) asked.current.add(id);
    let live = true;
    void (async () => {
      const found = new Map<string, TicketRow>();
      try {
        const page = await staff().tickets({ limit: 200 });
        for (const r of page.data) if (ticketIds.has(r.ticketId)) found.set(r.ticketId, r);
      } catch {
        // The line is a convenience; the card stands on its own.
      }
      const rest = missing.filter((id) => !found.has(id)).slice(0, 12);
      await Promise.all(
        rest.map((id) =>
          staff()
            .ticketDetail(id)
            .then((d) => void found.set(id, d.row))
            .catch(() => undefined),
        ),
      );
      if (live && found.size) setRows((prev) => new Map([...prev, ...found]));
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the id set
  }, [key]);
  return rows;
}

/** "To confirm": one card per decision, most urgent first. j/k move, Enter confirms, x rejects. */
export default function Inbox() {
  const t = useT();
  const inbox = useInbox();
  const cards = inbox.cards ?? [];
  const rows = useTicketRows(inbox.ticketIds);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [rejectTicks, setRejectTicks] = useState<Record<string, number>>({});
  const [results, setResults] = useState<Map<string, CardResult>>(new Map());
  const [decided, setDecided] = useState<{ id: string; headline: string }[]>([]);
  const [batchAsk, setBatchAsk] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState<unknown>(null);

  useEffect(() => {
    document.title = `${t('nav.confirm')} · ${t('app.title')}`;
  }, [t]);

  const index = Math.max(0, cards.findIndex((c) => c.id === activeId));
  const active = cards[index];
  const oneTap = useMemo(() => cards.filter(isOneTap), [cards]);

  const remember = (ids: readonly string[]) =>
    setDecided((prev) => {
      const fresh = ids.flatMap((id) => {
        const c = cards.find((x) => x.id === id);
        return c ? [{ id, headline: headlineOf(c) }] : [];
      });
      return [...fresh, ...prev.filter((p) => !ids.includes(p.id))].slice(0, 8);
    });
  const merge = (m: Map<string, CardResult>) => setResults((prev) => new Map([...prev, ...m]));

  const decide = async (d: DecisionRequest) => {
    try {
      const m = resultsByCard((await staff().decide(d)).results);
      merge(m);
      if (m.get(d.cardId)?.ok) remember([d.cardId]);
    } catch (e) {
      merge(new Map([[d.cardId, { ok: false, message: errorMessage(t, e) }]]));
    }
    await inbox.reload();
  };

  const confirmAll = () => {
    setBatchBusy(true);
    setBatchError(null);
    confirmSelected(staff(), oneTap, new Set(oneTap.map((c) => c.id)))
      .then(
        (m) => {
          merge(m);
          remember([...m.entries()].filter(([, r]) => r.ok).map(([id]) => id));
          setBatchAsk(false);
        },
        (e: unknown) => setBatchError(e),
      )
      .finally(() => {
        setBatchBusy(false);
        void inbox.reload();
      });
  };

  const move = (d: number) => {
    const next = cards[Math.min(cards.length - 1, Math.max(0, index + d))];
    if (next) setActiveId(next.id);
  };
  useHotkeys({
    j: () => move(1),
    ArrowDown: () => move(1),
    k: () => move(-1),
    ArrowUp: () => move(-1),
    Enter: (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('button,a,summary,[role=menu]') || !active) return false;
      void decide({ cardId: active.id, outcome: 'confirm' });
    },
    x: () => {
      if (!active) return false;
      setRejectTicks((r) => ({ ...r, [active.id]: (r[active.id] ?? 0) + 1 }));
    },
  });

  const contextOf = (ticketId: string, fallback: string): CardContext => {
    const r = rows.get(ticketId);
    return r ? { ticketTitle: r.title, line: ticketLine(r) || null } : { ticketTitle: fallback, line: null };
  };

  return (
    <section aria-labelledby="inbox-title" className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 py-8 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 id="inbox-title" className="ark-t-display-24 m-0">{t('inbox.title')}</h1>
          <p className="ark-t-display-14 m-0 mt-1 text-[var(--ark-text-subtle)]">
            {inbox.cards && cards.length > 0 ? t('inbox.intro', { n: cards.length }) : t('inbox.introEmpty')}
          </p>
        </div>
        {oneTap.length > 1 && !batchAsk && (
          <button type="button" className={cardBtn} onClick={() => setBatchAsk(true)}>
            {t('inbox.confirmAll', { n: oneTap.length })}
          </button>
        )}
      </header>

      {batchAsk && (
        <div role="alertdialog" aria-label={t('inbox.confirmAllTitle', { n: oneTap.length })} className="flex flex-col gap-3 rounded-[16px] border border-[var(--ark-text-default)] p-4">
          <p className="m-0 text-[14px]">{t('inbox.confirmAllTitle', { n: oneTap.length })}</p>
          <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-[13px] text-[var(--ark-text-subtle)]">
            {oneTap.map((c) => (
              <li key={c.id}>{headlineOf(c)}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <button type="button" className={cardBtnPrimary} onClick={confirmAll} disabled={batchBusy}>
              {batchBusy && <Spinner />}
              {t('inbox.confirmAllYes', { n: oneTap.length })}
            </button>
            <button type="button" className={cardBtn} onClick={() => setBatchAsk(false)} disabled={batchBusy}>{t('common.cancel')}</button>
          </div>
          {batchError ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, batchError)}</p> : null}
        </div>
      )}

      {inbox.error && !inbox.cards ? <ErrorState message={errorMessage(t, inbox.error)} onRetry={() => void inbox.reload()} /> : null}
      {!inbox.cards && !inbox.error && <Loading />}
      {inbox.cards && cards.length === 0 && (
        <div className="flex flex-col items-center gap-3 py-10">
          <StationMark size={36} />
          <EmptyState title={t('inbox.emptyTitle')} body={t('inbox.emptyBody')} action={<Link to="/tickets" className="ark-focusable underline underline-offset-4">{t('inbox.seeTickets')}</Link>} />
        </div>
      )}

      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {cards.map((c, i) => (
          <li key={c.id} onFocusCapture={() => setActiveId(c.id)} onMouseDown={() => setActiveId(c.id)}>
            <DecisionCardView card={c} context={contextOf(c.ticketId, t('activity.openTicket'))} active={i === index} rejectTick={rejectTicks[c.id] ?? 0} result={results.get(c.id)} onDecide={decide} />
          </li>
        ))}
      </ul>

      {cards.length > 0 && <p className="m-0 text-center text-[12px] text-[var(--ark-text-subtle)]">{t('inbox.keys')}</p>}

      {decided.length > 0 && (
        <section aria-labelledby="decided-title" className="flex flex-col gap-2 border-t border-[var(--ark-divider)] pt-4">
          <h2 id="decided-title" className="ark-t-mono-11uc m-0 text-[var(--ark-text-subtle)]">{t('inbox.decidedJustNow')}</h2>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {decided.map((d) => {
              const r = results.get(d.id);
              return (
                <li key={d.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                  <span aria-hidden>✓</span>
                  <span>{d.headline}</span>
                  {r && r.ok && r.denials.length > 0 && <ResultLine result={r} />}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </section>
  );
}
