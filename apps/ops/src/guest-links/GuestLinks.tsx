import { useEffect, useState } from 'react';
import type { GuestLink, GuestLinkInfo, ReservationSummary } from '@arbio-station/api-client';
import { ErrorState, Loading } from '@arbio-station/ui';
import { staff } from '../api';
import { useResource } from '../data/useResource';
import { useDirectory } from '../data/directory';
import { dateTime } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { ReservationPicker } from '../reservations/ReservationPicker';
import { btn, btnPrimary, btnQuiet, h2, Spinner } from '../ui/chips';
import { errorMessage } from '../ui/errors';
import { Qr } from '../ui/Qr';

export type LinkState = 'active' | 'revoked' | 'expired';
export const linkState = (l: GuestLinkInfo, now = Date.now()): LinkState =>
  l.revokedAt ? 'revoked' : Date.parse(l.expiresAt) <= now ? 'expired' : 'active';

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The link just minted: shown once (the token is not stored in the browser), with copy and QR. */
function FreshLink({ link, onDismiss }: { link: GuestLink; onDismiss(): void }) {
  const t = useT();
  const loc = useLocale();
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="flex flex-col gap-3 rounded-[12px] border-[1.5px] border-[var(--ark-text-default)] p-3">
      <p className="m-0 text-[13px] font-medium">{t('links.fresh')}</p>
      <div className="flex flex-wrap items-start gap-4">
        <Qr value={link.url} label={t('links.qr')} size={160} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <input readOnly value={link.url} aria-label={t('links.url')} onFocus={(e) => e.target.select()} className="ark-focusable w-full rounded-md border border-[var(--ark-divider-strong)] bg-[var(--ark-background-tint)] px-2 py-1.5 font-mono text-[12px]" />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btnPrimary} onClick={() => void copy(link.url).then(setCopied)}>{t('links.copy')}</button>
            <button type="button" className={btnQuiet} onClick={onDismiss}>{t('common.done')}</button>
            <span role="status" className="text-[12px] text-[var(--ark-text-subtle)]">
              {copied === true ? t('links.copied') : copied === false ? t('links.copyFailed') : ''}
            </span>
          </div>
          <p className="m-0 text-[12px] text-[var(--ark-text-subtle)]">{t('links.expires', { when: dateTime(link.expiresAt, loc) })}</p>
          <p className="m-0 text-[12px] text-[var(--ark-text-subtle)]">{t('links.onceHint')}</p>
        </div>
      </div>
    </div>
  );
}

/** Mint, list and revoke guest links for one reservation (`/guest-links`). */
export function GuestLinkManager({ reservationId }: { reservationId: string }) {
  const t = useT();
  const loc = useLocale();
  const dir = useDirectory();
  const res = useResource(() => staff().guestLinks(reservationId), [reservationId]);
  const [fresh, setFresh] = useState<GuestLink | null>(null);
  const [minting, setMinting] = useState(false);
  const [mintError, setMintError] = useState<unknown>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<unknown>(null);
  useEffect(() => setFresh(null), [reservationId]);

  const mint = () => {
    setMinting(true);
    setMintError(null);
    staff()
      .guestLink(reservationId)
      .then((l) => {
        setFresh(l);
        void res.reload();
      }, setMintError)
      .finally(() => setMinting(false));
  };
  const revoke = (linkId: string) => {
    setRevoking(linkId);
    setRevokeError(null);
    staff()
      .revokeGuestLink(linkId)
      .then(() => {
        setConfirmRevoke(null);
        void res.reload();
      }, setRevokeError)
      .finally(() => setRevoking(null));
  };
  const links = [...(res.data?.links ?? [])].sort((a, b) => Date.parse(b.issuedAt) - Date.parse(a.issuedAt));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnPrimary} onClick={mint} disabled={minting}>
          {minting && <Spinner />}
          {t('links.create')}
        </button>
        {mintError ? <span role="alert" className="text-[13px] text-[var(--ark-red)]">{errorMessage(t, mintError)}</span> : null}
      </div>
      {fresh && <FreshLink link={fresh} onDismiss={() => setFresh(null)} />}
      <h3 className={`${h2} m-0`}>{t('links.existing')}</h3>
      {res.error && !res.data ? <ErrorState message={errorMessage(t, res.error)} onRetry={() => void res.reload()} /> : null}
      {!res.data && !res.error && <Loading />}
      {res.data && links.length === 0 && <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">{t('links.none')}</p>}
      {links.length > 0 && (
        <ul className="m-0 flex list-none flex-col p-0 text-[13px]">
          {links.map((l) => {
            const st = linkState(l);
            return (
              <li key={l.linkId} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--ark-divider)] py-2">
                <span className={`font-mono text-[10px] uppercase ${st === 'active' ? 'text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}>{t(`links.state.${st}`)}</span>
                <span>{t('links.issued', { who: dir.names.get(l.issuedBy) ?? l.issuedBy, when: dateTime(l.issuedAt, loc) })}</span>
                <span className="text-[var(--ark-text-subtle)]">
                  {st === 'revoked' ? t('links.revokedAt', { when: dateTime(l.revokedAt, loc) }) : t('links.expires', { when: dateTime(l.expiresAt, loc) })}
                </span>
                <span className="flex-1" />
                {st === 'active' &&
                  (confirmRevoke === l.linkId ? (
                    <span className="inline-flex items-center gap-2">
                      <span>{t('links.revokeConfirm')}</span>
                      <button type="button" className={`${btn} border-[var(--ark-red)] text-[var(--ark-red)]`} onClick={() => revoke(l.linkId)} disabled={revoking === l.linkId}>
                        {revoking === l.linkId && <Spinner />}
                        {t('links.revoke')}
                      </button>
                      <button type="button" className={btnQuiet} onClick={() => setConfirmRevoke(null)}>{t('common.cancel')}</button>
                    </span>
                  ) : (
                    <button type="button" className={btn} onClick={() => setConfirmRevoke(l.linkId)}>{t('links.revoke')}</button>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      {revokeError ? <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{errorMessage(t, revokeError)}</p> : null}
    </div>
  );
}

export default function GuestLinksPage() {
  const t = useT();
  const [r, setR] = useState<ReservationSummary | null>(null);
  useEffect(() => {
    document.title = `${t('nav.links')} · ${t('app.title')}`;
  }, [t]);
  return (
    <section aria-labelledby="links-title" className="mx-auto flex w-full max-w-[760px] flex-col gap-5 overflow-auto px-4 py-6">
      <div>
        <h1 id="links-title" className="ark-t-display-32 m-0">{t('links.title')}</h1>
        <p className="ark-t-display-14 m-0 mt-1 text-[var(--ark-text-subtle)]">{t('links.intro')}</p>
      </div>
      <ReservationPicker value={r} onChange={setR} autoFocus />
      {r && <GuestLinkManager reservationId={r.reservationId} />}
    </section>
  );
}
