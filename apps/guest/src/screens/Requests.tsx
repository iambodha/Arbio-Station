import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { clients } from '../clients';
import type { StayRequest, StayRequestKind } from '../clients/types';
import { getLocale, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Divider } from '../ui/Divider';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { StatusDot, type DotTone } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';
import { REQUEST_CATALOG } from './requests/catalog';
import { RowBody, type Actions } from './requests/Forms';

const TONE: Record<StayRequest['status'], DotTone> = {
  draft: 'ring', requested: 'amber', available: 'lime', awaiting_payment: 'lime', confirmed: 'ink', unavailable: 'ring', declined: 'ring',
};

export default function Requests() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const [params] = useSearchParams();
  const [rows, setRows] = useState<StayRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(params.get('kind'));
  const [err, setErr] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    clients.requests.list(reservationId).then(setRows, () => setFailed(true));
  }, [reservationId]);
  useEffect(load, [load]);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true); setErr(false);
    try { await job(); setRows(await clients.requests.list(reservationId)); } catch { setErr(true); } finally { setBusy(false); }
  };
  const actions: Actions = {
    busy,
    send: (kind, payload) => run(() => clients.requests.create(reservationId, kind, payload)),
    respond: (id, r) => run(() => clients.requests.respond(id, r)),
  };

  if (failed) return <ErrorState onRetry={load} />;
  if (!rows) return <Loading />;

  const latest = (kind: StayRequestKind) => rows.filter(r => r.kind === kind).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).at(-1);
  const money = (n: number) => new Intl.NumberFormat(getLocale(), { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);

  return (
    <div className="flex flex-col gap-2">
      <h1 className="ark-t-display-40">{t('requests.title')}</h1>
      <p className="ark-t-display-14 mb-6 text-[var(--ark-text-subtle)]">{t('requests.intro')}</p>
      {err && <p role="alert" className="ark-t-display-14 mb-2">{t('requests.error')}</p>}
      <ul>
        {REQUEST_CATALOG.filter(c => c.showWhen(stay)).map(({ kind, price }) => {
          const r = latest(kind);
          const status = r?.status;
          const offer = status === 'unavailable' && typeof r?.payload.alternative === 'string'; // we offer another flat: the guest's turn
          const yourTurn = offer || status === 'awaiting_payment' || (status === 'available' && kind !== 'pet');
          const shownPrice = (r?.price ?? price)?.amount;
          const isOpen = open === kind || status === 'confirmed' || (yourTurn && open !== `-${kind}`);
          const id = `req-${kind}`;
          return (
            <li key={kind}>
              <Divider />
              <div className="py-5">
                <div className="flex items-baseline justify-between gap-4">
                  <h2 className="ark-t-display-18">
                    <button type="button" className="ark-focusable rounded-sm text-left" aria-expanded={isOpen} aria-controls={id}
                      onClick={() => setOpen(isOpen ? `-${kind}` : kind)}>{t(`requests.kind.${kind}`)}</button>
                  </h2>
                  {shownPrice !== undefined && (
                    <span className="ark-t-mono-14 shrink-0">{money(shownPrice)}
                      {(r?.price?.proposed ?? true) && <span className="ml-2 text-[var(--ark-text-subtle)]">{t('requests.proposed')}</span>}
                    </span>
                  )}
                </div>
                <div className="ark-t-display-14 mt-1 flex items-center justify-between gap-4 text-[var(--ark-text-subtle)]">
                  <span className="flex items-center gap-2">
                    {status && <><StatusDot tone={offer ? 'lime' : TONE[status]} /><span>{t(offer ? 'requests.status.offer' : `requests.status.${status}`)}</span></>}
                  </span>
                  {kind !== 'change_booking' && !isOpen && (
                    <TextLink onClick={() => setOpen(kind)}>{t(r ? 'requests.show' : 'requests.open')}</TextLink>
                  )}
                  {isOpen && status !== 'confirmed' && <TextLink onClick={() => setOpen(`-${kind}`)}>{t('requests.hide')}</TextLink>}
                </div>
                {isOpen && <div id={id} className="mt-4"><RowBody kind={kind} stay={stay} r={r} a={actions} /></div>}
              </div>
            </li>
          );
        })}
      </ul>
      <Divider />
    </div>
  );
}
